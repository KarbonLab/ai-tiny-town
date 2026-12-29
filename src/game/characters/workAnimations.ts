import type { WorkAnimationBinding } from './activityAnimation';
import type { OptionalCharacterClip } from './characterClips';

type WorkAnimation = OptionalCharacterClip & WorkAnimationBinding;

/** Fixed poses qualified at each primary workstation slot. Other slots use directional idle. */
export const WORK_ANIMATIONS: readonly WorkAnimation[] = [
    {
        key: 'farmer/farmer_sow',
        artwork: 'farmer',
        role: 'work:sow',
        activity: 'working',
        locationId: 'farm',
        slotIndex: 0,
        facing: 'fixed',
        origin: { x: 32, y: 48 }
    },
    {
        key: 'blacksmith/blacksmith_hammer',
        artwork: 'blacksmith',
        role: 'work:hammer',
        activity: 'working',
        locationId: 'smithy',
        slotIndex: 0,
        facing: 'fixed',
        origin: { x: 32, y: 48 }
    },
    {
        key: 'merchant/merchant_offer',
        artwork: 'merchant',
        role: 'work:offer',
        activity: 'working',
        locationId: 'market',
        slotIndex: 0,
        facing: 'fixed',
        origin: { x: 32, y: 48 }
    }
];
