/**
 * Expression evaluator for workflow conditions, transforms and trigger filters.
 *
 * Expressions are written by users, so they are parsed and interpreted here —
 * never handed to eval/new Function, which no blocklist can make safe.
 *
 * Supported: literals, arrays, property access (a.b, a["b"], a?.b), arithmetic,
 * comparisons, && || ?? !, and ternaries. There are no calls, assignments or
 * globals, and only an object's own properties are readable, so prototypes and
 * constructors are out of reach.
 */

const MAX_LENGTH = 2_000;
const MAX_DEPTH = 64;

type Token =
  | { kind: "value"; value: string | number }
  | { kind: "name"; value: string }
  | { kind: "op"; value: string }
  | { kind: "end"; value: "" };

const OPERATORS = [
  "===", "!==", "==", "!=", "<=", ">=", "&&", "||", "??", "?.",
  "<", ">", "+", "-", "*", "/", "%", "!", "?", ":", "(", ")", "[", "]", ",", ".",
];

const ESCAPES: Record<string, string> = { n: "\n", t: "\t", r: "\r" };

function tokenize(src: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (/\s/.test(c)) { i++; continue; }

    if (c === "'" || c === '"' || c === "`") {
      let out = "";
      i++;
      while (i < src.length && src[i] !== c) {
        if (c === "`" && src[i] === "$" && src[i + 1] === "{") throw new Error("Template placeholders are not supported");
        if (src[i] === "\\") {
          i++;
          if (i >= src.length) break;
          out += ESCAPES[src[i]] ?? src[i];
        } else {
          out += src[i];
        }
        i++;
      }
      if (i >= src.length) throw new Error("Unterminated string");
      i++;
      tokens.push({ kind: "value", value: out });
      continue;
    }

    const num = /^(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?/.exec(src.slice(i));
    if (num) {
      i += num[0].length;
      if (/[\w$]/.test(src[i] ?? "")) throw new Error("Invalid number");
      tokens.push({ kind: "value", value: Number(num[0]) });
      continue;
    }

    const name = /^[A-Za-z_$][\w$]*/.exec(src.slice(i));
    if (name) {
      i += name[0].length;
      tokens.push({ kind: "name", value: name[0] });
      continue;
    }

    const op = OPERATORS.find((o) => src.startsWith(o, i));
    // "a?.5:b" is a ternary, not optional chaining.
    if (op === "?." && /\d/.test(src[i + 2] ?? "")) {
      tokens.push({ kind: "op", value: "?" });
      i++;
      continue;
    }
    if (!op) throw new Error(`Unexpected character "${c}"`);
    i += op.length;
    tokens.push({ kind: "op", value: op });
  }
  tokens.push({ kind: "end", value: "" });
  return tokens;
}

type Scope = Record<string, unknown>;
type Node = (scope: Scope) => unknown;

const LITERALS = new Map<string, unknown>([
  ["true", true], ["false", false], ["null", null], ["undefined", undefined],
]);

const BINARY: string[][] = [
  ["===", "!==", "==", "!="],
  ["<", ">", "<=", ">="],
  ["+", "-"],
  ["*", "/", "%"],
];

/** Objects and functions have user-controllable conversions; operators only take plain values. */
function primitive(v: unknown): string | number | boolean | null | undefined {
  if (v === null || v === undefined) return v;
  if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") return v;
  throw new Error("Operators only work on text, numbers and true/false");
}

function applyBinary(op: string, a: unknown, b: unknown): unknown {
  if (op === "===") return a === b;
  if (op === "!==") return a !== b;
  // "x == null" is a common emptiness check, so allow it for objects too.
  if ((op === "==" || op === "!=") && (a == null || b == null)) return (a == b) === (op === "==");
  const l = primitive(a) as never;
  const r = primitive(b) as never;
  switch (op) {
    case "==": return l == r;
    case "!=": return l != r;
    case "<": return l < r;
    case ">": return l > r;
    case "<=": return l <= r;
    case ">=": return l >= r;
    case "+": return l + r;
    case "-": return l - r;
    case "*": return l * r;
    case "/": return l / r;
    case "%": return l % r;
    default: throw new Error(`Unknown operator ${op}`);
  }
}

function readProperty(target: unknown, key: unknown): unknown {
  if (target === null || target === undefined) throw new Error(`Cannot read "${String(primitive(key))}" of ${target}`);
  const name = String(primitive(key));
  if (typeof target !== "string" && typeof target !== "object") return undefined;
  return Object.prototype.hasOwnProperty.call(target, name) ? (target as Scope)[name] : undefined;
}

/** Marks a chain cut short by `?.`, so `a?.b.c` is undefined when a is missing. */
const SHORT = Symbol("short-circuit");

class Parser {
  private pos = 0;
  private depth = 0;
  constructor(private readonly tokens: Token[]) {}

  parse(): Node {
    const node = this.ternary();
    if (this.peek().kind !== "end") throw new Error(`Unexpected "${this.peek().value}"`);
    return node;
  }

  private peek() { return this.tokens[this.pos]; }
  private isOp(...ops: string[]) {
    const t = this.peek();
    return t.kind === "op" && ops.includes(t.value);
  }
  private take(op: string): boolean {
    if (!this.isOp(op)) return false;
    this.pos++;
    return true;
  }
  private expect(op: string) {
    if (!this.take(op)) throw new Error(`Expected "${op}"`);
  }

  private ternary(): Node {
    if (++this.depth > MAX_DEPTH) throw new Error("Expression is nested too deeply");
    const test = this.logical(0);
    let node = test;
    if (this.take("?")) {
      const yes = this.ternary();
      this.expect(":");
      const no = this.ternary();
      node = (s) => (test(s) ? yes(s) : no(s));
    }
    this.depth--;
    return node;
  }

  private logical(level: number): Node {
    const op = ["??", "||", "&&"][level];
    if (!op) return this.binary(0);
    let left = this.logical(level + 1);
    while (this.take(op)) {
      const l = left;
      const r = this.logical(level + 1);
      left = op === "&&" ? (s) => l(s) && r(s) : op === "||" ? (s) => l(s) || r(s) : (s) => l(s) ?? r(s);
    }
    return left;
  }

  private binary(level: number): Node {
    if (level >= BINARY.length) return this.unary();
    let left = this.binary(level + 1);
    while (this.isOp(...BINARY[level])) {
      const op = this.tokens[this.pos++].value as string;
      const l = left;
      const r = this.binary(level + 1);
      left = (s) => applyBinary(op, l(s), r(s));
    }
    return left;
  }

  private unary(): Node {
    const ops: string[] = [];
    while (this.isOp("!", "-", "+")) ops.unshift(this.tokens[this.pos++].value as string);
    const node = this.postfix();
    if (ops.length === 0) return node;
    return (s) => ops.reduce<unknown>(
      (v, op) => (op === "!" ? !v : op === "-" ? -(primitive(v) as number) : +(primitive(v) as number)),
      node(s),
    );
  }

  private postfix(): Node {
    let node = this.primary();
    let chained = false;
    for (;;) {
      const optional = this.take("?.");
      let key: Node;
      if (this.take("[")) {
        key = this.ternary();
        this.expect("]");
      } else if (optional || this.take(".")) {
        const t = this.peek();
        if (t.kind !== "name") throw new Error("Expected a property name");
        this.pos++;
        key = () => t.value;
      } else {
        break;
      }
      chained = true;
      const target = node;
      node = (s) => {
        const v = target(s);
        if (v === SHORT || (optional && (v === null || v === undefined))) return SHORT;
        return readProperty(v, key(s));
      };
    }
    if (this.isOp("(")) throw new Error("Function calls are not allowed");
    if (!chained) return node;
    return (s) => {
      const v = node(s);
      return v === SHORT ? undefined : v;
    };
  }

  private primary(): Node {
    const t = this.peek();
    if (t.kind === "value") {
      this.pos++;
      return () => t.value;
    }
    if (t.kind === "name") {
      this.pos++;
      if (LITERALS.has(t.value)) return () => LITERALS.get(t.value);
      return (s) => {
        if (!Object.prototype.hasOwnProperty.call(s, t.value)) throw new Error(`Unknown name "${t.value}"`);
        return s[t.value];
      };
    }
    if (this.take("(")) {
      const node = this.ternary();
      this.expect(")");
      return node;
    }
    if (this.take("[")) {
      const items: Node[] = [];
      while (!this.isOp("]")) {
        items.push(this.ternary());
        if (!this.take(",")) break;
      }
      this.expect("]");
      return (s) => items.map((item) => item(s));
    }
    throw new Error(t.kind === "end" ? "Expression is incomplete" : `Unexpected "${t.value}"`);
  }
}

/** Evaluate `expression`; `scope` holds the only names it can refer to. Throws on invalid input. */
export function evaluateExpression(expression: string, scope: Record<string, unknown>): unknown {
  if (typeof expression !== "string") throw new Error("Expression must be text");
  if (expression.length > MAX_LENGTH) throw new Error(`Expression is longer than ${MAX_LENGTH} characters`);
  return new Parser(tokenize(expression)).parse()(scope);
}
