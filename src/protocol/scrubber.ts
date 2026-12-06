const isAlreadyRedacted = (val: string) => val.startsWith("[REDACTED:");

interface PatternRule {
  regex: RegExp;
  replace: (...args: string[]) => string;
}

const RULES: PatternRule[] = [
  // PEM private key blocks
  {
    regex: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
    replace: () => "[REDACTED:private_key]",
  },
  // Authorization Bearer / Basic tokens
  {
    regex: /\b(Bearer|Basic)\s+([A-Za-z0-9\-._~+/]+=*)/gi,
    replace: (_m, scheme) => `${scheme} [REDACTED:auth_token]`,
  },
  // Connection strings with embedded passwords (postgres://user:pass@host, mongodb+srv://...)
  {
    regex: /((?:https?|mongodb(?:\+srv)?|postgres(?:ql)?|mysql|redis|amqps?):\/\/[^:\s/]+:)([^\s/?#]+)(@)/gi,
    replace: (_m, prefix, pass, at) =>
      isAlreadyRedacted(pass) ? `${prefix}${pass}${at}` : `${prefix}[REDACTED:db_password]${at}`,
  },
  // Known API key prefixes (OpenAI/Anthropic/Stripe/GitHub/AWS/Slack)
  {
    regex: /\b(?:sk-[A-Za-z0-9_-]{16,}|sk_(?:live|test)_[A-Za-z0-9]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AKIA[0-9A-Z]{16}|xox[baprs]-[A-Za-z0-9-]{10,})\b/g,
    replace: () => "[REDACTED:api_key]",
  },
  // Generic key=value / key: value secrets (supports prefixed env vars, quoted multi-word values, horizontal whitespace only)
  {
    regex: /((?:^|[^A-Za-z0-9_-])(?:[A-Za-z0-9_.-]*[_-])?(?:api[_-]?key|secret|password|passwd|access[_-]?token|auth[_-]?token|client[_-]?secret)(?:[_-][A-Za-z0-9_.-]*)?[ \t]*[:=][ \t]*)(?:"([^"\r\n]{6,})"|'([^'\r\n]{6,})'|([^\s"',;}{]{6,}))/gi,
    replace: (_m, prefix, dqVal, sqVal, rawVal) => {
      const val = dqVal ?? sqVal ?? rawVal ?? "";
      const quote = dqVal !== undefined ? '"' : sqVal !== undefined ? "'" : "";
      return isAlreadyRedacted(val)
        ? `${prefix}${quote}${val}${quote}`
        : `${prefix}${quote}[REDACTED:secret]${quote}`;
    },
  },
];

export function scrubText(input: string): { text: string; count: number } {
  let text = input;
  let count = 0;

  for (const rule of RULES) {
    text = text.replace(rule.regex, (...args) => {
      const fullMatch = args[0] as string;
      const replacement = rule.replace(...(args as string[]));
      if (replacement !== fullMatch) count += 1;
      return replacement;
    });
  }

  return { text, count };
}

export function scrubObject<T>(value: T): { scrubbed: T; redactionCount: number } {
  let redactionCount = 0;

  const walk = (node: unknown): unknown => {
    if (typeof node === "string") {
      const res = scrubText(node);
      redactionCount += res.count;
      return res.text;
    }
    if (Array.isArray(node)) {
      return node.map(walk);
    }
    if (node !== null && typeof node === "object") {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(node)) {
        out[k] = walk(v);
      }
      return out;
    }
    return node;
  };

  return { scrubbed: walk(value) as T, redactionCount };
}