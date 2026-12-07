# Hidden Parameter Discovery

**A local-first Node.js command-line tool for discovering observed HTTP parameter names and generating reviewable candidates for potentially hidden parameters.**

Hidden Parameter Discovery (HPD) collects parameter names from HTTP traffic and web application source material, records where each name was observed, and uses patterns in the observed names to suggest additional candidates. It is intended for authorized security assessment, application inventory, and reconnaissance workflows.

> **Important:** Finding a parameter name does not prove that the parameter is accepted by the application, exploitable, or vulnerable. HPD is a discovery and analysis utility; it does not validate vulnerabilities or exploit targets.

## Contents

- [Features](#features)
- [How discovery works](#how-discovery-works)
- [Requirements](#requirements)
- [Installation](#installation)
- [Quick start](#quick-start)
- [Usage](#usage)
  - [Interactive mode](#interactive-mode)
  - [Scan one URL](#scan-one-url)
  - [Headless browser mode](#headless-browser-mode)
  - [Scan a URL list](#scan-a-url-list)
  - [Import a Burp Suite sitemap](#import-a-burp-suite-sitemap)
  - [Import a raw HTTP request](#import-a-raw-http-request)
  - [Analyze a saved HTTP response offline](#analyze-a-saved-http-response-offline)
  - [Custom request headers](#custom-request-headers)
- [Understanding results](#understanding-results)
- [Candidate review workflow](#candidate-review-workflow)
- [HTTP configuration](#http-configuration)
- [TLS and self-signed certificates](#tls-and-self-signed-certificates)
- [Rate and request behavior](#rate-and-request-behavior)
- [Data storage and privacy](#data-storage-and-privacy)
- [Troubleshooting](#troubleshooting)
- [Development and tests](#development-and-tests)
- [Limitations](#limitations)
- [Responsible use](#responsible-use)
- [License](#license)

## Features

- Extracts parameter names from HTTP request URLs, query strings, and supported request bodies.
- Extracts parameter names from HTTP responses, including supported structured response content.
- Examines redirect URLs and redirect response information.
- Parses HTML forms, links, selected HTML attributes, `data-*` attributes, and meta tags.
- Analyzes inline JavaScript and eligible application JavaScript files referenced by a page.
- Optionally launches Firefox to render a page, execute its JavaScript, and observe same-host Fetch/XHR and other browser HTTP traffic.
- Imports URL lists, Burp Suite XML sitemap exports, raw HTTP requests, and saved/raw HTTP responses.
- Tracks the source and context in which parameter names were found.
- Correlates observed names and expands naming patterns into **potential candidates**.
- Keeps observed parameters separate from generated candidates.
- Maintains candidate review states: `pending`, `accepted`, `rejected`, and `discovered`.
- Stores results locally, organized by root domain and hostname.

## How discovery works

HPD combines several sources of evidence:

1. **HTTP request:** request URL, query parameters, and supported request body formats.
2. **HTTP response:** supported response headers and response body structures.
3. **Redirects:** parameter names found in redirect destinations and redirect-related response data.
4. **HTML:** forms, links, attributes, data attributes, and meta tags.
5. **JavaScript:** inline scripts and eligible application JavaScript files referenced by the page.
6. **Headless browser (optional):** rendered DOM and observed same-host browser requests/responses, including Fetch/XHR traffic.
7. **Correlation and expansion:** naming patterns are inferred from parameters already observed for that host. The generated names are stored as candidates and are not automatically treated as real findings.

The tool scans the supplied URL and analyzes resources referenced by that page according to the implemented discovery logic. It is **not** a general-purpose crawler: it does not recursively crawl an entire website, discover every endpoint, or interactively explore application workflows.

## Requirements

- Node.js **20.18.1 or newer**, or Node.js 22 or newer.
- npm (included with standard Node.js installations).
- Internet/network access to the authorized target for live scans.
- Firefox and Playwright only if you intend to use headless mode.

Check your versions:

```bash
node --version
npm --version
```

## Installation

Clone the repository and install dependencies:

```bash
git clone https://github.com/HexSheilds/Hidden-Parameter-Discovery.git
cd Hidden-Parameter-Discovery
npm install
```

No global installation is required. Run the application from the project directory so that it can read `config/http.json` and create the local `results/` directory there.

## Quick start

Start the interactive command line:

```bash
npm start
```

Or scan one authorized URL directly:

```bash
npm start -- https://example.com/
```

Display command-line options:

```bash
npm start -- --help
```

Display the version:

```bash
npm start -- --version
```

Replace `https://example.com/` with a URL belonging to a system you own or are explicitly authorized to assess.

## Usage

### Interactive mode

Run:

```bash
npm start
```

HPD opens a prompt:

```text
hpd>
```

Available commands:

| Command | Description |
|---|---|
| `help` | Show available commands and examples. |
| `status` | Show that the CLI components are initialized. |
| `status <URL>` | Show candidate counts for the URL's host. |
| `scan <URL>` | Run a standard HTTP scan. |
| `scan --headless <URL>` | Run a standard scan and a headless Firefox analysis. |
| `candidates <URL>` | List all candidates for the host. |
| `candidates <URL> pending` | List candidates awaiting review. |
| `candidates <URL> accepted` | List accepted candidates. |
| `candidates <URL> rejected` | List rejected candidates. |
| `candidates <URL> discovered` | List candidates later observed in real traffic. |
| `accept <URL> <PARAMETER>` | Mark a candidate as accepted. |
| `reject <URL> <PARAMETER>` | Mark a candidate as rejected. |
| `exit` or `quit` | Exit the interactive prompt. |

Example session:

```text
hpd> scan https://example.com/
hpd> candidates https://example.com/
hpd> candidates https://example.com/ pending
hpd> accept https://example.com/ account_id
hpd> reject https://example.com/ legacy_value
hpd> status https://example.com/
hpd> exit
```

Use the exact parameter name shown in the candidate list. Candidate decisions are retained in the local host inventory.

### Scan one URL

Run a standard scan without entering interactive mode:

```bash
npm start -- https://example.com/
```

The standard scan sends the configured HTTP request, analyzes the response and referenced resources supported by HPD, saves observed parameter names and their provenance, and generates candidates from observed names.

### Headless browser mode

Headless mode uses Firefox to load the page, execute page JavaScript, inspect the rendered DOM, and observe browser traffic to the same hostname as the supplied target.

Install Playwright as an optional dependency and download Firefox:

```bash
npm install --no-save playwright
npx playwright install firefox
```

Run a headless scan:

```bash
npm start -- --headless https://example.com/
```

Headless mode can also be used from the interactive prompt:

```text
hpd> scan --headless https://example.com/
```

Headless mode behavior and boundaries:

- It is opt-in; ordinary scans do not require Playwright or Firefox.
- It executes the page's JavaScript in Firefox.
- It observes browser requests and responses for the target hostname; it does not collect arbitrary third-party host traffic as target findings.
- It does not click buttons, submit forms, crawl additional pages, or intentionally perform state-changing interactions.
- Firefox is closed after the scan.
- The configured Firefox User-Agent, TLS verification behavior, and navigation timeout are used.

### Scan a URL list

Create a UTF-8 text file containing one absolute HTTP or HTTPS URL per line. Blank lines and lines beginning with `#` are ignored.

Example `urls.txt`:

```text
# Authorized test targets only
https://example.com/
https://app.example.net/account
https://staging.example.org/search?q=test
```

Run:

```bash
npm start -- --urls urls.txt
```

URLs are scanned sequentially. Duplicate URLs are removed during input parsing. Each URL is stored in its own hostname inventory. If one URL fails, HPD reports the error and continues with the remaining URLs. The process exits with a non-zero status if any URL fails.

Combine with headless mode:

```bash
npm start -- --headless --urls urls.txt
```

### Import a Burp Suite sitemap

Export a sitemap from Burp Suite as XML, then provide the exported file:

```bash
npm start -- --burp-sitemap sitemap.xml
```

HPD parses URL entries from the XML export, removes duplicates, and scans the resulting URLs sequentially. This imports sitemap URL entries; it does not import Burp issue findings or automatically replay a Burp project.

Headless mode can be combined with the sitemap input:

```bash
npm start -- --headless --burp-sitemap sitemap.xml
```

### Import a raw HTTP request

HPD can analyze a request saved from Burp Suite or another HTTP client without sending that request to the target:

```bash
npm start -- --raw-request request.txt
```

The request file must contain a valid HTTP request line and a `Host` header, or an absolute request URL. For origin-form request targets, HTTP is assumed unless an explicit URL is supplied. To preserve an HTTPS origin, use `--url`:

```bash
npm start -- --raw-request request.txt --url https://example.com/path
```

The explicit URL hostname must match the request's `Host` header. The HTTP method, query string, and supported body formats are passed to the request extractor. Cookie and custom-header parameter extraction is controlled by `config/http.json`.

This mode is offline: the supplied request is parsed, not transmitted. The imported request file is limited to 10 MB.

### Analyze a saved HTTP response offline

Analyze a raw HTTP response file without making a network request. Since a raw response does not identify the original request URL, supply it with `--url`:

```bash
npm start -- --offline response.txt --url https://example.com/path
```

You can also analyze a scan directory created by HPD:

```bash
npm start -- --offline results/example.com/www.example.com/scan-<timestamp>
```

The directory should contain `http-response.json` and `response-body.txt`. HPD uses the saved response metadata and body to perform offline extraction. External JavaScript files are not downloaded in offline mode. Raw import files are limited to 10 MB.

### Custom request headers

Pass one or more custom headers in direct scan mode. Quote each complete header so values containing spaces remain one argument:

```bash
npm start -- https://example.com/ \
  --header 'X-Test-Header: custom value' \
  --header 'Authorization: Bearer YOUR_AUTH_TOKEN'
```

For headless mode:

```bash
npm start -- --headless https://example.com/ \
  --header 'X-Test-Header: custom value'
```

The custom headers are applied to the initial HTTP request and same-host browser requests. Header values are used to make requests but are not written into parameter-source records. The HTTP client/browser manages headers such as `Host`, `User-Agent`, `Content-Length`, and connection/transfer headers; these cannot be overridden through `--header`. Use `config/http.json` for persistent header configuration.

**Credential handling:** avoid placing real credentials directly in shell history or shared command examples. Use temporary, least-privilege test credentials and remove them after testing. Do not commit credentials or target-specific headers to Git.

## Understanding results

All scan data is written to a local `results/` directory under the current project directory. Results are separated by root domain and hostname. A typical structure looks like this:

```text
results/
└── example.com/
    └── www.example.com/
        ├── parameters.txt
        ├── parameter-sources.json
        ├── parameter-candidates.json
        └── scan-2026-01-01T12-00-00-000Z/
            ├── scan-info.json
            ├── http-response.json
            └── response-body.txt
```

The timestamp and hostname in your actual output will differ.

### Host inventory files

| File | Purpose |
|---|---|
| `parameters.txt` | Deduplicated list of parameter names actually observed by HPD for that host. |
| `parameter-sources.json` | Evidence/provenance records describing where parameter names were observed. |
| `parameter-candidates.json` | Potential names generated from patterns, along with candidate status and history. |

### Per-scan files

| File | Purpose |
|---|---|
| `scan-info.json` | Scan metadata such as target, timestamps, status, counts, and headless statistics when used. |
| `http-response.json` | HTTP response metadata and headers, with selected sensitive values redacted. |
| `response-body.txt` | Saved response body used for analysis, with selected sensitive values redacted. |

The response snapshot is useful for later offline analysis. Treat the entire `results/` directory as potentially sensitive: it can contain target URLs, application content, parameter names, and technical details even when common credential patterns are redacted.

### Observed parameters versus candidates

This distinction is central to HPD:

- **Observed parameter:** a name extracted from actual request/response/source evidence processed by the tool. It is written to `parameters.txt`.
- **Candidate:** a possible name generated through pattern correlation or expansion. It is written to `parameter-candidates.json` and awaits review.

A generated candidate is not proof that the application uses that parameter. HPD does not automatically add generated candidates to `parameters.txt`.

## Candidate review workflow

Candidate records have one of four statuses:

| Status | Meaning |
|---|---|
| `pending` | Generated candidate waiting for manual review. |
| `accepted` | Manually accepted by the operator as worth retaining for follow-up. |
| `rejected` | Manually rejected by the operator. |
| `discovered` | A candidate was subsequently observed in real evidence. |

List all candidates:

```text
hpd> candidates https://example.com/
```

Filter by status:

```text
hpd> candidates https://example.com/ pending
hpd> candidates https://example.com/ discovered
```

Accept or reject a candidate:

```text
hpd> accept https://example.com/ account_id
hpd> reject https://example.com/ old_parameter
```

A later observation can reconcile a candidate with real evidence and mark it as `discovered`. Accepted and rejected decisions are preserved by the candidate lifecycle logic; review the stored candidate history when auditing prior decisions.

## HTTP configuration

HTTP behavior is configured in:

```text
config/http.json
```

The checked-in configuration is a starting point. Review it before running scans and change values only when appropriate for your authorized test environment.

| Setting | Purpose |
|---|---|
| `userAgent` | User-Agent used by the HTTP client. |
| `headers` | Persistent request headers. |
| `cookies` | Persistent cookie string, if needed for an authorized test session. |
| `method` | Request method; supported values are `GET`, `HEAD`, and `POST`. |
| `timeoutMs` | Request timeout in milliseconds. |
| `concurrency` | Request concurrency. The current implementation requires this to be `1`. |
| `delayMs` | Base delay between requests. |
| `randomDelayMs` | Additional random delay range. |
| `requestsPerMinute` | Configured request-rate limit. |
| `maxRetries` | Maximum retry count. |
| `redirect` | Redirect policy: `follow`, `manual`, or `error`. |
| `verifyTls` | Whether TLS certificate verification is enabled. |
| `extraction` | Optional extraction switches for cookie and header-derived names. |

### Optional cookie and header extraction

The following switches are disabled by default:

```json
"extraction": {
  "cookieNames": false,
  "setCookieNames": false,
  "headerNames": false,
  "headerJsonKeys": false,
  "headerValuePairs": false
}
```

Set an individual value to `true` to enable that extraction source:

| Setting | What it extracts |
|---|---|
| `cookieNames` | Names from request `Cookie` headers. |
| `setCookieNames` | Names from response `Set-Cookie` headers. |
| `headerNames` | Non-standard request and response header names. |
| `headerJsonKeys` | JSON object keys found inside custom header values. |
| `headerValuePairs` | `key=value` pairs found inside custom header values. |

These options are shared by normal scans, headless scans, raw request imports, and offline response analysis. Query parameters and supported body extraction are handled independently.

If you add authentication cookies or custom headers to the configuration, keep your local copy private and never commit real credentials. Before sharing results, inspect them for sensitive content and target-specific information.

## TLS and self-signed certificates

TLS behavior is controlled by `verifyTls` in `config/http.json`.

The supplied configuration currently sets:

```json
"verifyTls": false
```

With this setting, certificate verification is disabled. This allows connections to test environments that use self-signed or otherwise untrusted certificates, but it also means HPD cannot verify that the remote server's certificate is valid or that the connection is protected from an active man-in-the-middle attack.

- Keep this behavior only when it is required for your authorized testing environment.
- Do not interpret a successful HTTPS connection as proof that the server certificate is trusted.
- For ordinary production destinations, enable verification by setting `verifyTls` to `true`.
- Headless mode follows the configured TLS verification behavior.

This setting is intentional for environments where self-signed certificates are part of the test setup; change it only if your testing requirements call for it.

## Rate and request behavior

The default configuration is deliberately conservative: one request at a time, a delay between requests, and a configured requests-per-minute limit. Do not increase request rates simply to make scans finish faster.

Before scanning, confirm the target is in scope, choose a suitable time window, and coordinate with the system owner if the environment is production or shared. HPD may fetch referenced application JavaScript files, so the scan can make more than one request even when a single starting URL is supplied.

## Data storage and privacy

HPD writes its results to `results/` and does not require a remote account or upload scan results to a hosted service as part of its normal workflow.

The response storage layer redacts several common sensitive patterns, including common token/secret/password-like field names, bearer/basic authorization values, and cookie values in supported locations. This is a defense-in-depth measure, **not a guarantee that every secret or personal datum will be detected**. Custom formats, encoded values, unusual field names, and application-specific secrets may remain in saved content.

Recommended handling:

- Treat `results/` as confidential assessment data.
- Do not commit scan output, raw requests, raw responses, cookies, tokens, or credentials.
- Keep real credentials out of `config/http.json` in shared branches.
- Review exported or shared reports manually before distribution.
- Use synthetic/example domains and data in issues, screenshots, documentation, and tests.
- If you accidentally create sensitive local output, remove it from the relevant local folder and check your Git staging area before committing.

The project should keep generated scan output out of version control. Check `.gitignore` and `git status --short` before pushing any changes.

## Troubleshooting

### `npm` or Node.js version errors

Check the installed versions:

```bash
node --version
npm --version
```

Install a supported Node.js release (20.18.1+ or 22+) and then reinstall dependencies:

```bash
npm install
```

### Playwright or Firefox is unavailable

Headless mode requires the optional Playwright package and Firefox browser binary. Install them with:

```bash
npm install --no-save playwright
npx playwright install firefox
```

If you only need standard HTTP scans, do not enable `--headless`.

### TLS certificate errors

For an authorized lab using a self-signed certificate, check the `verifyTls` setting described in [TLS and self-signed certificates](#tls-and-self-signed-certificates). Remember that disabling verification weakens server identity checks.

### Request timeout or connection failure

- Confirm the target URL is correct and reachable from your machine.
- Check DNS, proxy, firewall, and network access.
- Review `timeoutMs`, `maxRetries`, and the configured request rate.
- Check whether the target requires authentication or a specific header.
- Ensure you have permission to access the target and that the service is available.

### No candidates are displayed

Candidates are generated from patterns in observed parameter names. A small or irregular set of observed names may not produce candidates. Check `parameters.txt` and `parameter-sources.json` first. Remember that candidate generation is not a guarantee that hidden parameters exist.

### Import file is rejected

- Confirm the file is a regular text/XML file in the expected format.
- Ensure the file is no larger than 10 MB.
- For raw HTTP requests, include a valid request line and `Host` header, or provide an absolute request URL.
- For offline response files, provide the original URL using `--url`.
- Use a matching hostname between the explicit URL and the imported request's `Host` header.

## Development and tests

Install dependencies:

```bash
npm install
```

Run the complete automated test suite:

```bash
npm test
```

Run the CLI help output:

```bash
npm start -- --help
```

### Project structure

```text
.
├── config/
│   ├── bindings.json
│   └── http.json
├── src/
│   ├── cli/                 # Interactive prompt and argument parsing
│   ├── core/
│   │   ├── correlation/     # Pattern detection, correlation, expansion
│   │   ├── domain/          # URL and domain handling
│   │   ├── storage/         # Local result persistence
│   │   ├── import-parsers.js
│   │   ├── import-manager.js
│   │   └── scan-manager.js
│   ├── extractors/          # HTTP, HTML, redirect, and JavaScript extractors
│   ├── http/                # HTTP client, configuration, headless browser
│   └── index.js             # Application entry point
├── tests/                   # Automated tests
├── package.json
├── package-lock.json
└── README.md
```

## Limitations

- HPD discovers parameter names; it does not prove that a parameter is active, accepted, sensitive, or vulnerable.
- Candidate generation is heuristic/pattern-based and may produce false positives or miss names that do not follow recognizable patterns.
- The tool is not a vulnerability scanner or exploitation framework.
- It does not recursively crawl a complete website or enumerate every endpoint.
- Headless mode observes same-host browser traffic but does not click controls, submit forms, or explore authenticated workflows automatically.
- Offline response analysis does not fetch external JavaScript resources.
- Some application-specific encodings, protocols, content types, and parameter formats may not be recognized.
- Sensitive-data redaction is best-effort and must not replace manual review.

## Responsible use

Use HPD only against:

- Systems you own; or
- Systems for which you have explicit written authorization and a clearly defined scope.

Respect program scope, rate limits, terms of service, privacy requirements, and applicable laws. Do not use this tool to access, collect, or process data outside your authorization. Stop if a scan causes unexpected load or service impact.

**A parameter name or URL discovered by HPD is not, by itself, evidence of a security vulnerability.** Validate findings carefully and only within the permitted scope.

## License

This project currently declares the **ISC** license in `package.json`. If you redistribute or publish the project, include the corresponding license text in a `LICENSE` file so that the repository clearly communicates the applicable license terms.

---

<p align="center">Built for responsible web security research and authorized assessment.</p>