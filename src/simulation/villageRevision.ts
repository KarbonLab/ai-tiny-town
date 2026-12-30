/**
 * Increment this when simulation rules change the meaning or continuation of a
 * checkpoint. This includes movement, slot placement, clock, schedules,
 * encounter and conversation rules, validation, and event allocation.
 */
const RULES_REVISION = 2;

/** Canonicalize configuration object keys, retaining behavior-sensitive array order. */
function canonicalConfig(value: unknown): unknown {
    if (Array.isArray(value)) {
        return value.map(canonicalConfig);
    }
    if (value !== null && typeof value === 'object') {
        const entry = value as Record<string, unknown>;
        return Object.fromEntries(Object.keys(entry).sort().map((key) => [key, canonicalConfig(entry[key])]));
    }
    return value;
}

/** A compatibility fingerprint for trusted world configuration, not save authentication. */
export function villageCompatibilityRevision(configuration: object, rulesRevision = RULES_REVISION): string {
    const config = JSON.stringify(canonicalConfig(configuration));
    let fingerprint = 0xcbf29ce484222325n;
    for (let index = 0; index < config.length; index += 1) {
        fingerprint = BigInt.asUintN(64, (fingerprint ^ BigInt(config.charCodeAt(index))) * 0x100000001b3n);
    }
    return `rules-${rulesRevision}-${fingerprint.toString(16).padStart(16, '0')}`;
}
