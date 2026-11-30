export function redact(value: string): string {
  return value
    .replace(
      /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----[\s\S]*?-----END (?:[A-Z0-9]+ )*PRIVATE KEY-----/g,
      (match) =>
        match
          .split('\n')
          .map(
            (line, index) =>
              `${index > 0 && /^[+\- ]/.test(line) ? line[0] : ''}[REDACTED PRIVATE KEY]`,
          )
          .join('\n'),
    )
    .replace(/\bgh[pousr]_[A-Za-z0-9_]{20,}\b/g, '[REDACTED TOKEN]')
    .replace(/\bgithub_pat_[A-Za-z0-9_]{20,}\b/g, '[REDACTED TOKEN]')
    .replace(/\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g, '[REDACTED AWS KEY]')
    .replace(/\bsk-(?:proj-|ant-)?[A-Za-z0-9_-]{20,}\b/g, '[REDACTED API KEY]')
    .replace(
      /((?:["']?(?:api[_-]?key|access[_-]?token|auth[_-]?token|client[_-]?secret|password|passwd|secret[_-]?key|token)["']?)[ \t]*[:=][ \t]*)(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s,;}\r\n]+)/gi,
      '$1"[REDACTED]"',
    )
    .replace(
      /(\bAuthorization[ \t]*[:=][ \t]*["']?(?:Bearer|Basic)[ \t]+)[^\s"'\r\n]+/gi,
      '$1[REDACTED]',
    );
}

export function markdownText(value: string): string {
  return redact(value)
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '')
    .replace(/[\r\n]+/g, ' ')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/([\\`*_{}\[\]<>()|!#])/g, '\\$1')
    .replace(/@/g, '@\u200b');
}
