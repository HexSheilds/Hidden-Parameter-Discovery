const MAX_PARAMETER_LENGTH = 256;

function detectNameStyle(name) {
    const letters = name.replace(/[^a-zA-Z]/g, '');

    if (letters && letters === letters.toUpperCase()) {
        if (name.includes('_')) return 'uppercase_snake_case';
        if (name.includes('-')) return 'uppercase_kebab-case';
        return 'uppercase';
    }

    if (name.includes('_')) return 'snake_case';
    if (name.includes('-')) return 'kebab-case';

    if (/^[A-Z]/.test(name)) {
        return 'PascalCase';
    }

    if (/[a-z][A-Z]/.test(name)) {
        return 'camelCase';
    }

    return 'plain';
}

function splitWords(value) {
    return value
        // APIKey -> API Key
        .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
        // userId -> user Id
        .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
        // user2Id -> user 2 Id
        .replace(/([a-zA-Z])([0-9])/g, '$1 $2')
        .replace(/([0-9])([a-zA-Z])/g, '$1 $2')
        .split(/[^a-zA-Z0-9]+/)
        .filter(Boolean);
}

export function tokenizeParameterName(value) {
    if (typeof value !== 'string') {
        throw new TypeError('Parameter name must be a string');
    }

    const original = value.trim();

    if (!original) {
        throw new Error('Parameter name cannot be empty');
    }

    if (original.length > MAX_PARAMETER_LENGTH) {
        throw new Error('Parameter name exceeds maximum length');
    }

    const tokens = splitWords(original);

    if (tokens.length === 0) {
        throw new Error('Parameter name contains no alphanumeric tokens');
    }

    return {
        original,
        tokens,
        normalizedTokens: tokens.map(token => token.toLowerCase()),
        style: detectNameStyle(original),
        separators: [...new Set(original.match(/[_-]+/g) || [])]
    };
}
