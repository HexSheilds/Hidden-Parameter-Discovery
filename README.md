
# Hidden Parameter Discovery

A Node.js CLI tool for discovering real HTTP parameters and generating evidence-based candidates for potential hidden parameters.

## Requirements

- Node.js 20.18.1 or newer (or Node.js 22+)
- npm

## Installation

```bash
npm ci
```

`npm ci` installs the exact dependency versions recorded in `package-lock.json`. You can use `npm install` when intentionally updating dependencies.

## Usage

### Interactive mode

Start the interactive CLI:

```bash
npm start
```

Available commands:

| Command | Description |
|---|---|
| `help` | Display available commands |
| `status` | Display CLI status |
| `status <URL>` | Display candidate statistics for a host |
| `scan <URL>` | Scan a target URL |
| `candidates <URL>` | List all candidates |
| `candidates <URL> pending` | List pending candidates |
| `candidates <URL> accepted` | List accepted candidates |
| `candidates <URL> rejected` | List rejected candidates |
| `candidates <URL> discovered` | List discovered candidates |
| `accept <URL> <PARAMETER>` | Accept a candidate |
| `reject <URL> <PARAMETER>` | Reject a candidate |
| `exit` | Exit the CLI |

Example:

```text
hpd> scan https://example.com
hpd> candidates https://example.com
hpd> candidates https://example.com pending
hpd> accept https://example.com user_id
hpd> reject https://example.com old_token
hpd> status https://example.com
hpd> exit
```

### Direct scan mode

Run a scan without entering interactive mode:

```bash
npm start -- https://example.com
```

### Headless scan

Headless mode runs the target in Firefox, executes page JavaScript, extracts the rendered DOM, and observes same-host HTTP requests and responses (including Fetch/XHR). It reuses the existing extractors and stores parameter names and provenance only; request/response values are not written by the Headless module.

Install the optional browser automation package and Firefox once:

```bash
npm install --no-save playwright
npx playwright install firefox
```

Run a Headless scan:

```bash
npm start -- --headless https://example.com
```

Interactive mode also supports:

```text
hpd> scan --headless https://example.com
```

Headless mode is opt-in. It uses the configured Firefox User-Agent, respects the configured TLS verification setting and navigation timeout, and only records traffic whose hostname matches the target hostname. It does not click elements, submit forms, crawl other pages, or perform state-changing interactions. Firefox is closed after each scan.

### Multiple URLs and Burp Sitemap

Scan URLs sequentially from a text file (one absolute HTTP or HTTPS URL per line; blank lines and `#` comments are ignored):

```bash
npm start -- --urls urls.txt
```

Import a Burp Suite XML sitemap export. URL entries are deduplicated and scanned sequentially:

```bash
npm start -- --burp-sitemap sitemap.xml
```

Both modes can be combined with `--headless` and repeated `--header` options. Each URL is stored under its own hostname inventory. A failed URL is reported and does not prevent later URLs from being processed; the process exits non-zero if any URL fails.

### Raw HTTP Request import

Analyze a request saved from Burp or another HTTP tool without sending it to the target:

```bash
npm start -- --raw-request request.txt
```

The request must contain a valid HTTP request line and a `Host` header (or an absolute request URL). Origin-form requests default to HTTP; specify `--url https://example.com` to preserve an HTTPS origin. The supplied URL's host must match the request's `Host` header. The method, query string and supported body formats are passed to the existing request extractor. Cookie and custom-header extraction follows the optional `config/http.json` settings. Only parameter names and provenance are stored.

### Offline HTTP Response analysis

Analyze a raw HTTP response file without making a network request. Supply the URL because a raw response does not contain its request URL:

```bash
npm start -- --offline response.txt --url https://example.com/path
```

You can also pass a saved scan directory containing `http-response.json` and `response-body.txt`:

```bash
npm start -- --offline results/example.com/www.example.com/scan-<timestamp>
```

Offline analysis extracts supported response-body parameters and optionally extracts response headers according to `config/http.json`, plus HTML forms, links, attributes and inline JavaScript where applicable. External JavaScript is not downloaded in offline mode. Raw import files are limited to 10 MB. Imported response bodies and request values are not copied into new scan artifacts.

### Help and version

```bash
npm start -- --help
npm start -- --version
```

## Discovery scope

The tool focuses on parameter discovery through:

- HTTP request parameters
- HTTP response parameters
- Redirect-related parameters
- HTML forms and links
- HTML attributes and data attributes
- HTML meta tags
- Inline JavaScript
- Application JavaScript files
- Pattern detection, correlation and expansion

Filename Discovery, Endpoint Discovery, and vulnerability testing are outside the scope of this version.

## Results

Results are isolated by root domain and hostname.

The host inventory includes:

- `parameters.txt`: Real parameters observed during scanning.
- `parameter-sources.json`: Source and location provenance for discovered parameters.
- `parameter-candidates.json`: Potential parameters and their lifecycle history.

Individual scan outputs are stored separately under the host's scan directory. A scan directory includes:

- `scan-info.json`: scan status, timestamps, host information and sanitized target/final URL paths. URL query strings and fragments are not retained in this metadata.
- `http-response.json`: response status and sanitized response headers. Sensitive header values are redacted, and the saved response URL omits query strings and fragments.
- `response-body.txt`: a sanitized copy of the HTTP response body. Common credential-like values (such as passwords, tokens, authorization values and cookie values) are redacted where recognized.

The `results/` directory is excluded from Git by `.gitignore` because scan output can contain target-specific information. Redaction is a safeguard, not a guarantee that every application-specific secret will be recognized; protect scan output and review it before sharing.

### Candidate statuses

| Status | Meaning |
|---|---|
| `pending` | Generated candidate awaiting review |
| `accepted` | Manually accepted candidate |
| `rejected` | Manually rejected candidate |
| `discovered` | Candidate subsequently observed in real traffic |

Generated candidates are never automatically added to `parameters.txt`.

A candidate becomes discovered only after real observation evidence is recorded.

Accepted and rejected decisions are immutable.

## HTTP configuration

HTTP behavior is configured in:

```text
config/http.json
```

Configuration includes:

- User-Agent and headers
- HTTP method
- Request timeout
- Request concurrency
- Request delay
- Requests per minute
- Retry count
- Redirect handling
- TLS verification
- Per-source parameter extraction controls

`verifyTls` controls certificate validation. The supplied configuration keeps `verifyTls: false` to support trusted targets using self-signed certificates. This disables TLS certificate verification and makes HTTPS connections vulnerable to interception; set it to `true` when connecting to targets with valid certificates. Only disable verification for targets you trust and are authorized to assess.

### Optional Cookie and Header extraction

The `extraction` object in `config/http.json` controls these sources independently. All are disabled by default:

```json
"extraction": {
  "cookieNames": false,
  "setCookieNames": false,
  "headerNames": false,
  "headerJsonKeys": false,
  "headerValuePairs": false
}
```

- `cookieNames`: names from request `Cookie` headers
- `setCookieNames`: names from response `Set-Cookie` headers
- `headerNames`: non-standard request and response header names
- `headerJsonKeys`: JSON object keys inside custom header values
- `headerValuePairs`: `key=value` pairs inside custom header values

Set any option to `true` to enable that source. These settings are shared by normal HTTP scans, Headless scans, raw request imports, and offline response analysis. Query parameters and Body/JSON/XML extraction remain enabled independently.

Review the configuration before scanning.

## Testing

Run the complete test suite:

```bash
npm test
```

## Authorization

Only scan systems that you own or have explicit permission to assess.

This tool performs parameter discovery, not vulnerability exploitation.


### Custom HTTP headers

Pass one or more custom headers on the command line. Quote each complete header so values containing spaces remain a single argument:

```bash
npm start -- --headless https://example.com \
  --header 'X-Custom-Header: custom value' \
  --header 'Authorization: Bearer YOUR_TOKEN'
```

Custom headers are applied to the initial HTTP request and same-host browser requests. Header values are used for the request but are not written to parameter-source records. The default Firefox User-Agent and browser-managed transport headers cannot be overridden with `--header`. Use `config/http.json` for persistent header configuration.
