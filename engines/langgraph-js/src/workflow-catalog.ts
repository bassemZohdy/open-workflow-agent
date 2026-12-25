import { byCodePoint } from "./data-schema.js";

/** Semantic version 2.0 with core's limit on its length. */
const VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?(?:\+[0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*)?$/;
const MAX_VERSION_LENGTH = 256;

type Version = Readonly<{ release: readonly string[]; prerelease?: readonly string[] }>;

function parseVersion(text: string): Version | undefined {
  const match = text.length <= MAX_VERSION_LENGTH ? VERSION.exec(text) : null;
  if (match === null) return undefined;
  return { release: match.slice(1, 4), ...(match[4] === undefined ? {} : { prerelease: match[4].split(".") }) };
}

/** Without leading zeros, the longer number is the larger one. */
const compareNumbers = (left: string, right: string) => left.length - right.length || byCodePoint(left, right);

function compareIdentifiers(left: string, right: string): number {
  const numeric = [left, right].map((part) => /^\d+$/.test(part));
  if (numeric[0] !== numeric[1]) return numeric[0] ? -1 : 1;
  return numeric[0] ? compareNumbers(left, right) : byCodePoint(left, right);
}

/** Zero for versions that differ only in their build metadata. */
function compareVersions(left: Version, right: Version): number {
  for (const [index, part] of left.release.entries()) {
    const order = compareNumbers(part, right.release[index]);
    if (order !== 0) return order;
  }
  if (left.prerelease === undefined || right.prerelease === undefined) {
    return Number(left.prerelease === undefined) - Number(right.prerelease === undefined);
  }
  for (const [index, part] of left.prerelease.entries()) {
    if (right.prerelease[index] === undefined) return 1;
    const order = compareIdentifiers(part, right.prerelease[index]);
    if (order !== 0) return order;
  }
  return left.prerelease.length - right.prerelease.length;
}

export type Address = Readonly<{ namespace: string; name: string; version: string }>;

/** The workflows that `run: workflow` can start. Only the host adds to it; nothing is fetched. */
export class WorkflowCatalog<T> {
  private readonly entries = new Map<string, { address: Address; version: Version; text: string; workflow: T }>();

  /** `text` identifies the definition: a registered version cannot change. Returns why it was refused. */
  register(address: Address, text: string, workflow: T): string | undefined {
    const version = parseVersion(address.version);
    if (version === undefined) return "workflow catalog requires a valid bounded semantic version";
    const key = JSON.stringify([address.namespace, address.name, address.version]);
    const existing = this.entries.get(key);
    if (existing !== undefined && existing.text !== text) return "registered workflow version is immutable";
    this.entries.set(key, { address, version, text, workflow });
    return undefined;
  }

  find({ namespace, name, version }: Address): T | "missing" | "ambiguous" {
    if (version !== "latest") return this.entries.get(JSON.stringify([namespace, name, version]))?.workflow ?? "missing";
    const candidates = [...this.entries.values()].filter(({ address }) => address.namespace === namespace && address.name === name)
      .sort((left, right) => compareVersions(right.version, left.version));
    if (candidates.length === 0) return "missing";
    if (candidates.length > 1 && compareVersions(candidates[0].version, candidates[1].version) === 0) return "ambiguous";
    return candidates[0].workflow;
  }
}
