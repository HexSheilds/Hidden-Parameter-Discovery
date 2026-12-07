import { load } from 'cheerio';

function addParameter(findings, name) {
    if (typeof name !== 'string') return;

    const value = name.trim();

    if (!value || value.toUpperCase().startsWith('__VIEWSTATE')) {
        return;
    }

    findings.add(value);
}

export function extractHtmlForms(html) {
    const findings = new Set();
    const $ = load(html || '');

    $('form').each((_, form) => {
        $(form)
            .find('input, select, textarea, button')
            .each((_, element) => {
                const field = $(element);

                addParameter(findings, field.attr('name'));
                addParameter(findings, field.attr('id'));
            });
    });

    return [...findings];
}

export function extractHtmlLinks(html, baseUrl) {
    const findings = new Set();
    const $ = load(html || '');

    $('a[href], area[href]').each((_, element) => {
        const href = $(element).attr('href');

        if (!href) return;

        try {
            const url = new URL(href, baseUrl);

            for (const name of url.searchParams.keys()) {
                addParameter(findings, name);
            }
        } catch {
            // Ignore invalid URLs.
        }
    });

    return [...findings];
}


// Extract additional parameter names from the raw HTML source.
// Only explicitly meaningful attributes and meta declarations are accepted.
export function extractHtmlSourceDetails(html) {
    const $ = load(html || '');

    const htmlAttributes = new Set();
    const dataAttributes = new Set();
    const metaParameters = new Set();

    const add = (target, value) => {
        if (typeof value !== 'string') return;

        const name = value.trim();

        if (
            !name ||
            name.toUpperCase().startsWith('__VIEWSTATE') ||
            name.length > 256
        ) {
            return;
        }

        target.add(name);
    };

    // Form controls are also relevant when located outside a <form>
    // and associated through the HTML "form" attribute.
    $('input, select, textarea, button').each((_, element) => {
        const field = $(element);

        add(htmlAttributes, field.attr('name'));
        add(htmlAttributes, field.attr('id'));
    });

    // Explicit data attributes whose values represent parameter names.
    $('[data-param], [data-parameter], [data-field], [data-name]')
        .each((_, element) => {
            const item = $(element);

            for (const attribute of [
                'data-param',
                'data-parameter',
                'data-field',
                'data-name'
            ]) {
                add(dataAttributes, item.attr(attribute));
            }
        });

    // Only meta declarations that explicitly identify parameter names.
    $('meta[name][content]').each((_, element) => {
        const meta = $(element);
        const descriptor = (meta.attr('name') || '').trim();

        if (
            /(?:^|[-_])(?:param|parameter)(?:$|[-_])/i.test(descriptor) &&
            !/(?:token|secret|value)/i.test(descriptor)
        ) {
            add(metaParameters, meta.attr('content'));
        }
    });

    return {
        htmlAttributes: [...htmlAttributes],
        dataAttributes: [...dataAttributes],
        metaParameters: [...metaParameters]
    };
}
