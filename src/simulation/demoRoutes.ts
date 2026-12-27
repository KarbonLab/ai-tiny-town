/**
 * Temporary routes for the navigation demo. Not a daily schedule.
 * The wait is a presentation pause counted in movement ticks, not a scheduled
 * duration. Ten ticks are one real second at 1x (150 simulated seconds).
 */
export const DEMO_WAIT_TICKS = 10;

export interface DemoRoute {
    characterId: string;
    stops: readonly string[];
}

export const DEMO_ROUTES: readonly DemoRoute[] = [
    { characterId: 'farmer', stops: ['farm', 'windmill', 'town_square', 'home_farmer'] },
    { characterId: 'merchant', stops: ['market', 'inn', 'town_square', 'home_merchant'] },
    { characterId: 'blacksmith', stops: ['smithy', 'fountain', 'town_square', 'home_blacksmith'] }
];
