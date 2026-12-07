import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { HttpClient } from '../../src/http/http-client.js';
import { loadHttpConfig } from '../../src/http/http-config.js';

let server;
let client;
let baseUrl;
let retryCount = 0;
const requestOrder = [];

const config = {
    method: 'GET',
    userAgent: 'HiddenParameterDiscovery/1.0',
    headers: { 'X-Custom': 'test-header' },
    cookies: 'sessionId=test123',
    timeoutMs: 2000,
    delayMs: 0,
    randomDelayMs: 0,
    requestsPerMinute: 60000,
    maxRetries: 1,
    redirect: 'follow',
    verifyTls: true
};

before(async () => {
    server = http.createServer((req, res) => {
        if (req.url === '/headers') {
            res.writeHead(200, { 'content-type': 'application/json' });
            res.end(JSON.stringify({
                userAgent: req.headers['user-agent'],
                custom: req.headers['x-custom'],
                cookie: req.headers.cookie
            }));
            return;
        }

        if (req.url === '/post') {
            let body = '';
            req.on('data', chunk => body += chunk);
            req.on('end', () => {
                res.writeHead(200);
                res.end(body);
            });
            return;
        }

        if (req.url === '/redirect') {
            res.writeHead(302, { location: '/final' });
            res.end();
            return;
        }

        if (req.url === '/final') {
            res.writeHead(200);
            res.end('redirect-success');
            return;
        }

        if (req.url === '/chain-start?initialParameter=1') {
            res.writeHead(301, {
                location: '/chain-middle?middleParameter=2'
            });
            res.end('first-redirect-response');
            return;
        }

        if (req.url === '/chain-middle?middleParameter=2') {
            res.writeHead(302, {
                location: '/chain-final?finalParameter=3'
            });
            res.end('second-redirect-response');
            return;
        }

        if (req.url === '/chain-final?finalParameter=3') {
            res.writeHead(200);
            res.end('redirect-chain-success');
            return;
        }

        if (req.url === '/retry') {
            retryCount++;

            if (retryCount === 1) {
                res.writeHead(429, { 'Retry-After': '0' });
                res.end('rate-limited');
                return;
            }

            res.writeHead(200);
            res.end('retry-success');
            return;
        }

        if (req.url.startsWith('/order/')) {
            requestOrder.push(req.url.split('/').pop());
            res.writeHead(200);
            res.end('ok');
            return;
        }

        res.writeHead(404);
        res.end('not-found');
    });

    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));

    baseUrl = `http://127.0.0.1:${server.address().port}`;
    client = new HttpClient(config);
});

after(async () => {
    await client?.close();

    if (server?.listening) {
        await new Promise((resolve, reject) => {
            server.close(error => error ? reject(error) : resolve());
        });
    }
});

test('HTTP request returns response data', async () => {
    const response = await client.request(`${baseUrl}/final`);

    assert.equal(response.status, 200);
    assert.equal(response.body, 'redirect-success');
    assert.equal(response.attempts, 1);
    assert.equal(response.url, `${baseUrl}/final`);
});

test('Configured headers and cookies are sent', async () => {
    const response = await client.request(`${baseUrl}/headers`);
    const data = JSON.parse(response.body);

    assert.equal(data.userAgent, 'HiddenParameterDiscovery/1.0');
    assert.equal(data.custom, 'test-header');
    assert.equal(data.cookie, 'sessionId=test123');
});

test('default User-Agent from config is sent in HTTP requests', async () => {
    const defaultConfig = await loadHttpConfig();
    const defaultClient = new HttpClient(defaultConfig);

    try {
        const response = await defaultClient.request(`${baseUrl}/headers`);
        const data = JSON.parse(response.body);

        assert.equal(
            defaultConfig.userAgent,
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:140.0) Gecko/20100101 Firefox/140.0'
        );

        assert.equal(
            data.userAgent,
            defaultConfig.userAgent
        );
    } finally {
        await defaultClient.close();
    }
});

test('POST request sends configured body', async () => {
    const postClient = new HttpClient({
        ...config,
        method: 'POST',
        body: 'customerId=123&emailAddress=test'
    });

    try {
        const response = await postClient.request(`${baseUrl}/post`);

        assert.equal(response.status, 200);
        assert.equal(response.body, 'customerId=123&emailAddress=test');
    } finally {
        await postClient.close();
    }
});

test('HTTP redirects are followed', async () => {
    const response = await client.request(`${baseUrl}/redirect`);

    assert.equal(response.status, 200);
    assert.equal(response.url, `${baseUrl}/final`);
    assert.equal(response.redirected, true);
    assert.equal(response.body, 'redirect-success');
});

test('429 response is retried according to Retry-After', async () => {
    retryCount = 0;

    const response = await client.request(`${baseUrl}/retry`);

    assert.equal(retryCount, 2);
    assert.equal(response.status, 200);
    assert.equal(response.body, 'retry-success');
    assert.equal(response.attempts, 2);
});

test('Concurrent calls are executed sequentially', async () => {
    requestOrder.length = 0;

    await Promise.all([
        client.request(`${baseUrl}/order/first`),
        client.request(`${baseUrl}/order/second`),
        client.request(`${baseUrl}/order/third`)
    ]);

    assert.deepEqual(requestOrder, ['first', 'second', 'third']);
});

test('Request timeout is reported correctly', async () => {
    const slowServer = http.createServer((req, res) => {
        setTimeout(() => {
            res.writeHead(200);
            res.end('too-late');
        }, 300);
    });

    await new Promise(resolve => slowServer.listen(0, '127.0.0.1', resolve));

    const url = `http://127.0.0.1:${slowServer.address().port}`;

    const timeoutClient = new HttpClient({
        ...config,
        timeoutMs: 50,
        maxRetries: 0
    });

    try {
        await assert.rejects(
            timeoutClient.request(url),
            /timed out/i
        );
    } finally {
        await timeoutClient.close();
        await new Promise(resolve => slowServer.close(resolve));
    }
});

test('Timeout is retried when retries are enabled', async () => {
    let attempts = 0;

    const retryServer = http.createServer((req, res) => {
        attempts++;

        if (attempts === 1) {
            setTimeout(() => {
                if (!res.destroyed) {
                    res.writeHead(200);
                    res.end('late');
                }
            }, 200);
            return;
        }

        res.writeHead(200);
        res.end('retry-after-timeout');
    });

    await new Promise(resolve => retryServer.listen(0, '127.0.0.1', resolve));

    const url = `http://127.0.0.1:${retryServer.address().port}`;

    const timeoutClient = new HttpClient({
        ...config,
        timeoutMs: 50,
        maxRetries: 1
    });

    try {
        const response = await timeoutClient.request(url);

        assert.equal(attempts, 2);
        assert.equal(response.status, 200);
        assert.equal(response.body, 'retry-after-timeout');
        assert.equal(response.attempts, 2);
    } finally {
        await timeoutClient.close();
        await new Promise(resolve => retryServer.close(resolve));
    }
});

test('503 response is retried', async () => {
    let attempts = 0;

    const retryServer = http.createServer((req, res) => {
        attempts++;

        if (attempts === 1) {
            res.writeHead(503, { 'Retry-After': '0' });
            res.end('service-unavailable');
            return;
        }

        res.writeHead(200);
        res.end('service-restored');
    });

    await new Promise(resolve => retryServer.listen(0, '127.0.0.1', resolve));

    const url = `http://127.0.0.1:${retryServer.address().port}`;

    const retryClient = new HttpClient({
        ...config,
        maxRetries: 1
    });

    try {
        const response = await retryClient.request(url);

        assert.equal(attempts, 2);
        assert.equal(response.status, 200);
        assert.equal(response.body, 'service-restored');
        assert.equal(response.attempts, 2);
    } finally {
        await retryClient.close();
        await new Promise(resolve => retryServer.close(resolve));
    }
});

test('Retry limit is respected for repeated 503 responses', async () => {
    let attempts = 0;

    const retryServer = http.createServer((req, res) => {
        attempts++;
        res.writeHead(503, { 'Retry-After': '0' });
        res.end('service-unavailable');
    });

    await new Promise(resolve => retryServer.listen(0, '127.0.0.1', resolve));

    const url = `http://127.0.0.1:${retryServer.address().port}`;

    const retryClient = new HttpClient({
        ...config,
        maxRetries: 2
    });

    try {
        const response = await retryClient.request(url);

        assert.equal(attempts, 3);
        assert.equal(response.status, 503);
        assert.equal(response.attempts, 3);
    } finally {
        await retryClient.close();
        await new Promise(resolve => retryServer.close(resolve));
    }
});

test('Network connection errors are reported', async () => {
    const temporaryServer = http.createServer();

    await new Promise(resolve => temporaryServer.listen(0, '127.0.0.1', resolve));

    const port = temporaryServer.address().port;

    await new Promise(resolve => temporaryServer.close(resolve));

    const errorClient = new HttpClient({
        ...config,
        maxRetries: 0
    });

    try {
        await assert.rejects(
            errorClient.request(`http://127.0.0.1:${port}/unavailable`)
        );
    } finally {
        await errorClient.close();
    }
});

test('All intermediate redirect responses and URLs are preserved', async () => {
    const response = await client.request(
        `${baseUrl}/chain-start?initialParameter=1`
    );

    assert.equal(response.status, 200);
    assert.equal(response.url, `${baseUrl}/chain-final?finalParameter=3`);
    assert.equal(response.redirected, true);
    assert.equal(response.redirects.length, 2);

    assert.equal(response.redirects[0].status, 301);
    assert.equal(response.redirects[0].url, `${baseUrl}/chain-start?initialParameter=1`);
    assert.equal(response.redirects[0].location, '/chain-middle?middleParameter=2');

    assert.equal(response.redirects[1].status, 302);
    assert.equal(response.redirects[1].url, `${baseUrl}/chain-middle?middleParameter=2`);
    assert.equal(response.redirects[1].location, '/chain-final?finalParameter=3');
});

test('POST becomes GET after 302 redirect', async () => {
    let receivedMethod = '';
    let receivedBody = '';

    const methodServer = http.createServer(async (req, res) => {
        if (req.url === '/post-start') {
            res.writeHead(302, { location: '/post-destination' });
            res.end();
            return;
        }

        receivedMethod = req.method;

        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);

        receivedBody = Buffer.concat(chunks).toString();

        res.writeHead(200);
        res.end('ok');
    });

    await new Promise(resolve => methodServer.listen(0, '127.0.0.1', resolve));

    const url = `http://127.0.0.1:${methodServer.address().port}`;

    const postClient = new HttpClient({
        ...config,
        method: 'POST',
        maxRetries: 0
    });

    try {
        await postClient.request(`${url}/post-start`, {
            method: 'POST',
            body: 'parameter=value'
        });

        assert.equal(receivedMethod, 'GET');
        assert.equal(receivedBody, '');
    } finally {
        await postClient.close();
        await new Promise(resolve => methodServer.close(resolve));
    }
});

test('POST method and body are preserved after 307 redirect', async () => {
    let receivedMethod = '';
    let receivedBody = '';

    const methodServer = http.createServer(async (req, res) => {
        if (req.url === '/post-start') {
            res.writeHead(307, { location: '/post-destination' });
            res.end();
            return;
        }

        receivedMethod = req.method;

        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);

        receivedBody = Buffer.concat(chunks).toString();

        res.writeHead(200);
        res.end('ok');
    });

    await new Promise(resolve => methodServer.listen(0, '127.0.0.1', resolve));

    const url = `http://127.0.0.1:${methodServer.address().port}`;

    const postClient = new HttpClient({
        ...config,
        method: 'POST',
        maxRetries: 0
    });

    try {
        await postClient.request(`${url}/post-start`, {
            method: 'POST',
            body: 'parameter=value'
        });

        assert.equal(receivedMethod, 'POST');
        assert.equal(receivedBody, 'parameter=value');
    } finally {
        await postClient.close();
        await new Promise(resolve => methodServer.close(resolve));
    }
});

test('Manual redirect mode does not follow redirects', async () => {
    const response = await client.request(`${baseUrl}/redirect`, {
        redirect: 'manual'
    });

    assert.equal(response.status, 302);
    assert.equal(response.redirected, false);
    assert.equal(response.redirects.length, 0);
});

test('Error redirect mode rejects redirects', async () => {
    await assert.rejects(
        client.request(`${baseUrl}/redirect`, {
            redirect: 'error'
        }),
        /Redirect encountered/
    );
});

test('Sensitive headers are removed when redirect changes origin', async () => {
    let receivedAuthorization = null;
    let receivedCookie = null;

    const destinationServer = http.createServer((req, res) => {
        receivedAuthorization = req.headers.authorization || null;
        receivedCookie = req.headers.cookie || null;

        res.writeHead(200);
        res.end('destination');
    });

    await new Promise(resolve => destinationServer.listen(0, '127.0.0.1', resolve));

    const destinationUrl =
        `http://127.0.0.1:${destinationServer.address().port}/destination`;

    const redirectServer = http.createServer((req, res) => {
        res.writeHead(302, { location: destinationUrl });
        res.end();
    });

    await new Promise(resolve => redirectServer.listen(0, '127.0.0.1', resolve));

    const redirectUrl =
        `http://127.0.0.1:${redirectServer.address().port}/start`;

    const secureClient = new HttpClient({
        ...config,
        cookies: 'sessionId=secret',
        headers: {
            Authorization: 'Bearer secret-token'
        },
        maxRetries: 0
    });

    try {
        const response = await secureClient.request(redirectUrl);

        assert.equal(response.status, 200);
        assert.equal(receivedAuthorization, null);
        assert.equal(receivedCookie, null);
    } finally {
        await secureClient.close();
        await new Promise(resolve => redirectServer.close(resolve));
        await new Promise(resolve => destinationServer.close(resolve));
    }
});

test('303 redirect changes POST to GET and removes body', async () => {
    let receivedMethod = '';
    let receivedBody = '';

    const methodServer = http.createServer(async (req, res) => {
        if (req.url === '/post-start') {
            res.writeHead(303, { location: '/post-destination' });
            res.end();
            return;
        }

        receivedMethod = req.method;

        const chunks = [];
        for await (const chunk of req) {
            chunks.push(chunk);
        }

        receivedBody = Buffer.concat(chunks).toString();

        res.writeHead(200);
        res.end('ok');
    });

    await new Promise(resolve =>
        methodServer.listen(0, '127.0.0.1', resolve)
    );

    const url = `http://127.0.0.1:${methodServer.address().port}`;

    const postClient = new HttpClient({
        ...config,
        method: 'POST',
        maxRetries: 0
    });

    try {
        await postClient.request(`${url}/post-start`, {
            method: 'POST',
            body: 'parameter=value'
        });

        assert.equal(receivedMethod, 'GET');
        assert.equal(receivedBody, '');
    } finally {
        await postClient.close();
        await new Promise(resolve => methodServer.close(resolve));
    }
});

test('Request timeout remains active while the response body is being read', async () => {
    const slowBodyServer = http.createServer((req, res) => {
        res.writeHead(200, {
            'Content-Type': 'text/plain'
        });

        res.write('partial-response');

        setTimeout(() => {
            if (!res.destroyed) {
                res.end('-late-body');
            }
        }, 300);
    });

    await new Promise(resolve =>
        slowBodyServer.listen(0, '127.0.0.1', resolve)
    );

    const url = `http://127.0.0.1:${slowBodyServer.address().port}`;

    const timeoutClient = new HttpClient({
        ...config,
        timeoutMs: 60,
        maxRetries: 0
    });

    try {
        await assert.rejects(
            timeoutClient.request(url),
            /timed out/i
        );
    } finally {
        await timeoutClient.close();
        await new Promise(resolve => slowBodyServer.close(resolve));
    }
});
