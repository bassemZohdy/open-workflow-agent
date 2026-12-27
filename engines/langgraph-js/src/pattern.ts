/**
 * The regular expressions of data schemas, read and matched as Python's `re.search` does in core.
 *
 * `RegExp` reads some of them differently (`$`, `.`, `\d`, `\w`, `\s`) and can need exponential time.
 * This matcher follows all alternatives at once, so its time grows with the length of the pattern
 * times that of the text. What it cannot do that way, such as back-references, is not supported.
 */

export class PatternError extends Error {
  constructor(readonly reason: "invalid" | "unsupported") {
    super(reason);
    this.name = "PatternError";
  }
}

type Test = (character: number) => boolean;
type Assertion = "start" | "end" | "line-end" | "boundary";
type Node =
  | { kind: "character"; test: Test }
  | { kind: "assertion"; at: Assertion }
  | { kind: "group"; branches: Node[][] }
  | { kind: "repeat"; body: Node; least: number; most: number };
type Step = { test: Test } | { at: Assertion } | { next: [number, number] };

const MAX_STEPS = 5_000;
const MAX_NESTING = 50;

const isDigit: Test = (character) => /^\p{Nd}$/u.test(String.fromCodePoint(character));
const isWord: Test = (character) => /^[\p{L}\p{N}_]$/u.test(String.fromCodePoint(character));
/** What Python's `str.isspace` accepts. `\s` in JavaScript differs in five characters. */
export const isSpace: Test = (character) => (character >= 9 && character <= 13) || (character >= 28 && character <= 32)
  || [0x85, 0xa0, 0x1680, 0x2028, 0x2029, 0x202f, 0x205f, 0x3000].includes(character) || (character >= 0x2000 && character <= 0x200a);
const not = (test: Test): Test => (character) => !test(character);
const CATEGORIES: Readonly<Record<string, Test>> = {
  d: isDigit, D: not(isDigit), s: isSpace, S: not(isSpace), w: isWord, W: not(isWord),
};
const CONTROLS: Readonly<Record<string, number>> = { a: 7, f: 12, n: 10, r: 13, t: 9, v: 11 };
const HEXADECIMAL: Readonly<Record<string, number>> = { x: 2, u: 4, U: 8 };

class Parser {
  private readonly text: string[];
  private at = 0;

  constructor(pattern: string) {
    this.text = [...pattern];
  }

  parse(): Node {
    const root = this.alternatives(0);
    if (this.at < this.text.length) throw new PatternError("invalid");
    return root;
  }

  private take(character: string): boolean {
    if (this.text[this.at] !== character) return false;
    this.at += 1;
    return true;
  }

  private next(): string {
    if (this.at >= this.text.length) throw new PatternError("invalid");
    return this.text[this.at++];
  }

  private alternatives(depth: number): Node {
    if (depth > MAX_NESTING) throw new PatternError("unsupported");
    const branches = [this.sequence(depth)];
    while (this.take("|")) branches.push(this.sequence(depth));
    return { kind: "group", branches };
  }

  private sequence(depth: number): Node[] {
    const nodes: Node[] = [];
    while (this.at < this.text.length && this.text[this.at] !== "|" && this.text[this.at] !== ")") {
      const times = this.repetition();
      if (times === undefined) {
        nodes.push(this.atom(depth));
        continue;
      }
      const body = nodes.pop();
      if (body === undefined || body.kind === "assertion" || body.kind === "repeat") throw new PatternError("invalid");
      // `?` after it only changes which match is found. `+` changes whether there is one.
      if (!this.take("?") && this.text[this.at] === "+") throw new PatternError("unsupported");
      nodes.push({ kind: "repeat", body, least: times[0], most: times[1] });
    }
    return nodes;
  }

  private repetition(): [least: number, most: number] | undefined {
    if (this.take("*")) return [0, Infinity];
    if (this.take("+")) return [1, Infinity];
    if (this.take("?")) return [0, 1];
    if (this.text[this.at] !== "{") return undefined;
    const ahead = this.text.slice(this.at, this.at + 24).join("");
    if (/^\{[\d,]{23}/.test(ahead)) throw new PatternError("unsupported");
    const [written, least, comma, most] = /^\{(\d*)(,?)(\d*)\}/.exec(ahead) ?? [];
    // Python reads any other brace as itself.
    if (written === undefined || written === "{}") return undefined;
    this.at += written.length;
    const from = Number(least);
    const to = comma === "" ? from : most === "" ? Infinity : Number(most);
    if (to < from) throw new PatternError("invalid");
    return [from, to];
  }

  private atom(depth: number): Node {
    const character = this.next();
    switch (character) {
      case "^": return { kind: "assertion", at: "start" };
      case "$": return { kind: "assertion", at: "line-end" };
      case ".": return { kind: "character", test: (value) => value !== 10 };
      case "[": return { kind: "character", test: this.set() };
      case "(": {
        if (this.take("?") && !this.take(":")) throw new PatternError("unsupported");
        const group = this.alternatives(depth + 1);
        if (!this.take(")")) throw new PatternError("invalid");
        return group;
      }
      case "\\": {
        const name = this.next();
        if (name === "A") return { kind: "assertion", at: "start" };
        if (name === "Z") return { kind: "assertion", at: "end" };
        if (name === "b") return { kind: "assertion", at: "boundary" };
        // Python versions differ in `\B` for an empty text.
        if (name === "B") throw new PatternError("unsupported");
        const escaped = this.escape(name);
        return { kind: "character", test: typeof escaped === "number" ? (value) => value === escaped : escaped };
      }
      default: {
        const literal = character.codePointAt(0)!;
        return { kind: "character", test: (value) => value === literal };
      }
    }
  }

  /** The part of an escape sequence after its backslash that means the same inside and outside of a set. */
  private escape(name: string): number | Test {
    if (Object.hasOwn(CATEGORIES, name)) return CATEGORIES[name];
    if (Object.hasOwn(CONTROLS, name)) return CONTROLS[name];
    if (Object.hasOwn(HEXADECIMAL, name)) {
      const digits = this.text.slice(this.at, this.at + HEXADECIMAL[name]).join("");
      if (digits.length !== HEXADECIMAL[name] || !/^[0-9a-f]+$/i.test(digits)) throw new PatternError("invalid");
      this.at += digits.length;
      const value = Number.parseInt(digits, 16);
      if (value > 0x10ffff) throw new PatternError("invalid");
      // To Python, a pair of these is two characters, which no text contains.
      if (value >= 0xd800 && value <= 0xdfff) throw new PatternError("unsupported");
      return value;
    }
    // Back-references, octal numbers and names of characters.
    if (/^[0-9N]$/.test(name)) throw new PatternError("unsupported");
    if (/^[a-z]$/i.test(name)) throw new PatternError("invalid");
    return name.codePointAt(0)!;
  }

  private set(): Test {
    const negated = this.take("^");
    const tests: Test[] = [];
    const member = (): number | Test => {
      const character = this.next();
      if (character !== "\\") return character.codePointAt(0)!;
      const name = this.next();
      return name === "b" ? 8 : this.escape(name);
    };
    // A `]` in the first place is itself.
    for (let first = true; first || !this.take("]"); first = false) {
      const from = member();
      if (this.text[this.at] === "-" && this.text[this.at + 1] !== "]") {
        this.at += 1;
        const to = member();
        if (typeof from !== "number" || typeof to !== "number" || to < from) throw new PatternError("invalid");
        tests.push((value) => value >= from && value <= to);
      } else tests.push(typeof from === "number" ? (value) => value === from : from);
    }
    return (value) => tests.some((test) => test(value)) !== negated;
  }
}

/** Steps in the order of their numbers. The pattern has matched after the last one. */
function compile(root: Node): Step[] {
  const steps: Step[] = [];
  let written = 0;
  const write = (node: Node): void => {
    if (++written > MAX_STEPS) throw new PatternError("unsupported");
    if (node.kind === "character") steps.push({ test: node.test });
    else if (node.kind === "assertion") steps.push({ at: node.at });
    else if (node.kind === "group") {
      const ends: [number, number][] = [];
      node.branches.forEach((branch, index) => {
        const more = index < node.branches.length - 1;
        const fork: [number, number] = [steps.length + 1, 0];
        if (more) steps.push({ next: fork });
        branch.forEach(write);
        if (!more) return;
        const end: [number, number] = [0, 0];
        steps.push({ next: end });
        ends.push(end);
        fork[1] = steps.length;
      });
      for (const end of ends) end.fill(steps.length);
    } else {
      for (let count = 0; count < node.least; count++) write(node.body);
      if (node.most === Infinity) {
        const start = steps.length;
        const fork: [number, number] = [start + 1, 0];
        steps.push({ next: fork });
        write(node.body);
        steps.push({ next: [start, start] });
        fork[1] = steps.length;
        return;
      }
      const forks: [number, number][] = [];
      for (let count = node.least; count < node.most; count++) {
        const fork: [number, number] = [steps.length + 1, 0];
        steps.push({ next: fork });
        forks.push(fork);
        write(node.body);
      }
      for (const fork of forks) fork[1] = steps.length;
    }
  };
  write(root);
  return steps;
}

export type Pattern = (text: string, spend: () => void) => boolean;

/** Tells whether a text contains a match. It calls `spend` for each step, which can throw to stop it. */
export function compilePattern(source: string): Pattern {
  const steps = compile(new Parser(source).parse());
  return (text, spend) => {
    const characters = [...text].map((character) => character.codePointAt(0)!);
    const { length } = characters;
    const word = (index: number) => index >= 0 && index < length && isWord(characters[index]);
    const holds = (at: Assertion, index: number): boolean => {
      switch (at) {
        case "start": return index === 0;
        case "end": return index === length;
        case "line-end": return index === length || (index === length - 1 && characters[index] === 10);
        case "boundary": return word(index - 1) !== word(index);
      }
    };
    let waiting: number[] = [];
    for (let index = 0; index <= length; index++) {
      const seen = new Set<number>();
      const open = [0, ...waiting];
      waiting = [];
      while (open.length > 0) {
        const at = open.pop()!;
        if (seen.has(at)) continue;
        seen.add(at);
        spend();
        if (at === steps.length) return true;
        const step = steps[at];
        if ("next" in step) open.push(...step.next);
        else if ("at" in step) {
          if (holds(step.at, index)) open.push(at + 1);
        } else if (index < length && step.test(characters[index])) waiting.push(at + 1);
      }
    }
    return false;
  };
}
