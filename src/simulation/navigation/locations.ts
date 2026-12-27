export const LOCATION_CATEGORIES = ['residential', 'workplace', 'social', 'spawn'] as const;

export type LocationCategory = (typeof LOCATION_CATEGORIES)[number];

export interface LocationMarker {
    locationId: string;
    category: string;
    displayName: string;
}

/** Destinations the first schedules need. Additional homes use the same checks. */
export const REQUIRED_LOCATION_IDS = [
    'home_farmer',
    'home_merchant',
    'home_blacksmith',
    'home_villager',
    'farm',
    'barn',
    'market',
    'smithy',
    'windmill',
    'woodland',
    'town_square',
    'fountain',
    'inn',
    'chapel',
    'pond',
    'spawn_farmer',
    'spawn_merchant',
    'spawn_blacksmith'
] as const;

export function validateLocationMarkers(markers: readonly LocationMarker[]): string[] {
    const problems: string[] = [];
    const seen = new Map<string, number>();
    markers.forEach((marker, index) => {
        const label = marker.locationId.trim() === '' ? `marker ${index}` : marker.locationId;
        if (marker.locationId.trim() === '') {
            problems.push(`${label} has no locationId.`);
        }
        if (!LOCATION_CATEGORIES.includes(marker.category as LocationCategory)) {
            problems.push(`${label} has category "${marker.category}".`);
        }
        if (marker.displayName.trim() === '') {
            problems.push(`${label} has no displayName.`);
        }
        if (marker.locationId.trim() !== '') {
            seen.set(marker.locationId, (seen.get(marker.locationId) ?? 0) + 1);
        }
    });
    for (const [locationId, count] of seen) {
        if (count > 1) {
            problems.push(`${locationId} is used ${count} times.`);
        }
    }
    return problems;
}

export function missingLocationIds(markers: readonly LocationMarker[]): string[] {
    const present = new Set(markers.map((marker) => marker.locationId));
    return REQUIRED_LOCATION_IDS.filter((locationId) => !present.has(locationId));
}
