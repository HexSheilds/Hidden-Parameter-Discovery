import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { runHeadlessAnalysis } from '../../src/http/headless-browser.js';

function createMockFirefox({ finalUrl = 'http://example.test/page' } = {}) {
    const state = {
        launchOptions: null,
        contextOptions: null,
        contextClosed: false,
        browserClosed: false,
        navigationUrl: null,
        routeHandler: null,
        routedHeaders: null
    };

    const page = new EventEmitter();
    page.setDefaultNavigationTimeout = () => {};
    page.setDefaultTimeout = () => {};
    page.route = async (_pattern, handler) => { state.routeHandler = handler; };
    page.url = () => finalUrl;
    page.waitForLoadState = async () => {};
    page.content = async () => `
        <html><body>
          <form><input name="dynamicFormField" id="dynamicFieldId"></form>
          <script>const inlineDynamicParameter = 'x';</script>
        </body></html>`;
    page.goto = async url => {
        state.navigationUrl = url;
        if (state.routeHandler) {
            await state.routeHandler({
                request: () => ({
                    url: () => 'http://example.test/assets/app.js',
                    resourceType: () => 'script',
                    allHeaders: async () => ({ accept: '*/*' })
                }),
                continue: async ({ headers }) => { state.routedHeaders = headers; }
            });
        }
        const request = {
            url: () => 'http://example.test/api/data?networkQuery=1',
            method: () => 'POST',
            allHeaders: async () => ({
                'content-type': 'application/json',
                cookie: 'sessionId=secret-value'
            }),
            postData: () => JSON.stringify({ requestBodyKey: 'secret' })
        };
        page.emit('request', request);

        const response = {
            url: () => 'http://example.test/api/data',
            allHeaders: async () => ({
                'content-type': 'application/json',
                'x-response-parameter': 'present'
            }),
            text: async () => JSON.stringify({ responseBodyKey: true }),
            status: () => 200
        };
        page.emit('response', response);

        page.emit('response', {
            url: () => 'http://example.test/api/html-fragment',
            allHeaders: async () => ({ 'content-type': 'text/html' }),
            text: async () => '<form><input name="networkHtmlField"></form>',
            status: () => 200
        });
        return { status: () => 200 };
    };

    const context = {
        addCookies: async () => {},
        newPage: async () => page,
        close: async () => { state.contextClosed = true; }
    };

    const browser = {
        newContext: async options => {
            state.contextOptions = options;
            return context;
        },
        close: async () => { state.browserClosed = true; }
    };

    const firefox = {
        launch: async options => {
            state.launchOptions = options;
            return browser;
        }
    };

    return { firefox, state };
}

const config = {
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:140.0) Gecko/20100101 Firefox/140.0',
    headers: { Accept: 'text/html,*/*' },
    cookies: '',
    timeoutMs: 3000,
    verifyTls: false,
    extraction: {
        cookieNames: false,
        setCookieNames: false,
        headerNames: false,
        headerJsonKeys: false,
        headerValuePairs: false
    }
};

test('headless analysis extracts same-host network and rendered DOM parameters', async () => {
    const { firefox, state } = createMockFirefox();

    const result = await runHeadlessAnalysis({
        url: 'http://example.test/',
        config,
        browserType: firefox
    });

    for (const name of [
        'networkQuery',
        'requestBodyKey',
        'responseBodyKey',
        'networkHtmlField',
        'dynamicFormField',
        'dynamicFieldId',
        'inlineDynamicParameter'
    ]) {
        assert.ok(result.findings.includes(name), `Missing ${name}`);
    }

    assert.ok(!result.findings.includes('sessionId'));
    assert.ok(!result.findings.includes('x-response-parameter'));
    assert.ok(result.sourceRecords.some(record =>
        record.name === 'networkQuery' &&
        record.source.protocol === 'Headless HTTP'
    ));
    assert.ok(result.sourceRecords.some(record =>
        record.name === 'dynamicFormField' &&
        record.source.protocol === 'Headless HTML'
    ));
    assert.equal(state.launchOptions.headless, true);
    assert.equal(state.contextOptions.userAgent, config.userAgent);
    assert.equal(state.contextOptions.ignoreHTTPSErrors, true);
    assert.equal(state.contextClosed, true);
    assert.equal(state.browserClosed, true);
});

test('headless analysis does not parse rendered DOM after cross-host redirect', async () => {
    const { firefox } = createMockFirefox({
        finalUrl: 'https://other.example/page'
    });

    const result = await runHeadlessAnalysis({
        url: 'http://example.test/',
        config,
        browserType: firefox
    });

    assert.ok(!result.findings.includes('dynamicFormField'));
    assert.ok(!result.findings.includes('inlineDynamicParameter'));
});

test('headless analysis always closes browser when navigation fails', async () => {
    const { firefox, state } = createMockFirefox();
    const originalLaunch = firefox.launch;
    firefox.launch = async options => {
        const browser = await originalLaunch(options);
        const context = await browser.newContext({});
        const page = await context.newPage();
        page.goto = async () => { throw new Error('navigation failed'); };
        browser.newContext = async () => context;
        return browser;
    };

    await assert.rejects(
        runHeadlessAnalysis({
            url: 'http://example.test/',
            config,
            browserType: firefox
        }),
        /navigation failed/
    );
    assert.equal(state.browserClosed, true);
});


test('headless analysis receives configured custom headers', async () => {
    const { firefox, state } = createMockFirefox();
    const customConfig = {
        ...config,
        headers: {
            ...config.headers,
            'X-Custom-Header': 'custom-value'
        }
    };

    await runHeadlessAnalysis({
        url: 'http://example.test/',
        config: customConfig,
        browserType: firefox
    });

    assert.equal(state.routedHeaders['X-Custom-Header'], 'custom-value');
});


test('headless analysis honors explicitly enabled Cookie and Header extraction', async () => {
    const { firefox } = createMockFirefox();
    const enabledConfig = {
        ...config,
        extraction: {
            cookieNames: true,
            setCookieNames: true,
            headerNames: true,
            headerJsonKeys: true,
            headerValuePairs: true
        }
    };
    const result = await runHeadlessAnalysis({
        url: 'http://example.test/',
        config: enabledConfig,
        browserType: firefox
    });
    assert.ok(result.findings.includes('sessionId'));
    assert.ok(result.findings.includes('x-response-parameter'));
});
