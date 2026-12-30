import { describe, expect, it } from 'vitest';
import {
    GREETING_TEXT_MAX,
    parseConversationReply,
    parseGreetingReply,
    type GreetingContext,
    type GreetingProposal
} from '../../src/shared/decisions';
import { DEFAULT_EMOTIONAL_STATE } from '../../src/shared/emotions';
import { personalitySnapshotFor } from '../../src/shared/personalities';

describe('parseGreetingReply', () => {
    it('accepts a greet action and a short single-line text', () => {
        expect(parseGreetingReply({ action: 'greet', text: 'Good afternoon, Arthur!' })).toEqual({
            ok: true,
            action: 'greet',
            text: 'Good afternoon, Arthur!'
        });
        expect(parseGreetingReply({ action: 'greet', text: '  Hello  ' })).toEqual({
            ok: true,
            action: 'greet',
            text: 'Hello'
        });
        expect(parseGreetingReply({ action: 'greet', text: 'a'.repeat(GREETING_TEXT_MAX) })).toEqual({
            ok: true,
            action: 'greet',
            text: 'a'.repeat(GREETING_TEXT_MAX)
        });
    });

    it('rejects anything that is not that object', () => {
        expect(parseGreetingReply(null).ok).toBe(false);
        expect(parseGreetingReply('{"action":"greet","text":"Hi"}')).toMatchObject({ reason: 'not_object' });
        expect(parseGreetingReply([{ action: 'greet', text: 'Hi' }])).toMatchObject({ reason: 'not_object' });
        expect(parseGreetingReply({ action: 'greet', text: 'Hi', model: 'qwen' })).toMatchObject({ reason: 'extra_fields' });
        expect(parseGreetingReply({ action: 'wave', text: 'Hi' })).toMatchObject({ reason: 'bad_action' });
        expect(parseGreetingReply({ text: 'Hi' })).toMatchObject({ reason: 'bad_action' });
        expect(parseGreetingReply({ action: 'greet' })).toMatchObject({ reason: 'bad_text' });
        expect(parseGreetingReply({ action: 'greet', text: '' })).toMatchObject({ reason: 'bad_text' });
        expect(parseGreetingReply({ action: 'greet', text: '   ' })).toMatchObject({ reason: 'bad_text' });
        expect(parseGreetingReply({ action: 'greet', text: 'Hello\nthere' })).toMatchObject({ reason: 'bad_text' });
        expect(parseGreetingReply({ action: 'greet', text: 'Hello\u0000' })).toMatchObject({ reason: 'bad_text' });
        expect(parseGreetingReply({ action: 'greet', text: 'a'.repeat(GREETING_TEXT_MAX + 1) })).toMatchObject({
            reason: 'bad_text'
        });
    });

    it('keeps the context and proposal shapes available to a future provider', () => {
        const context = {
            day: 1,
            time: '12:44',
            locationId: 'inn',
            locationName: 'Inn',
            actorAffinity: 'neutral',
            actor: {
                id: 'farmer',
                name: 'Oliver',
                occupation: 'Farmer',
                activity: 'eating',
                personality: personalitySnapshotFor('farmer'),
                emotionalState: DEFAULT_EMOTIONAL_STATE
            },
            target: {
                id: 'blacksmith',
                name: 'Arthur',
                occupation: 'Blacksmith',
                activity: 'eating',
                personality: personalitySnapshotFor('blacksmith'),
                emotionalState: DEFAULT_EMOTIONAL_STATE
            }
        } satisfies GreetingContext;
        const proposal = {
            requestId: 'greeting:1',
            sessionId: 1,
            encounterId: 1,
            actorId: context.actor.id,
            targetId: context.target.id,
            action: 'greet',
            text: 'Good afternoon, Arthur!',
            providerId: 'rules',
            model: null
        } satisfies GreetingProposal;
        expect(parseGreetingReply({ action: proposal.action, text: proposal.text }).ok).toBe(true);
    });
});

describe('parseConversationReply', () => {
    it.each(['friendly', 'neutral', 'unpleasant'])('accepts %s', tone => {
        expect(parseConversationReply({ action: 'reply', text: '  I see.  ', tone })).toEqual({ ok: true, action: 'reply', text: 'I see.', tone });
    });

    it.each([undefined, null, 1, 'grateful'])('rejects an invalid tone %s', tone => {
        expect(parseConversationReply({ action: 'reply', text: 'I see.', ...(tone === undefined ? {} : { tone }) }))
            .toEqual({ ok: false, reason: 'bad_tone' });
    });

    it.each(['score', 'delta', 'targetId'])('rejects an unauthorized %s field', field => {
        expect(parseConversationReply({ action: 'reply', text: 'I see.', tone: 'friendly', [field]: 1 }))
            .toEqual({ ok: false, reason: 'extra_fields' });
    });
    it('accepts a reply action and rejects a greeting tag', () => {
        expect(parseConversationReply({ action: 'reply', tone: 'neutral', text: 'Busy. Three horseshoes left.' })).toEqual({
            ok: true,
            action: 'reply', tone: 'neutral',
            text: 'Busy. Three horseshoes left.'
        });
        expect(parseConversationReply({ action: 'greet', text: 'Hello' })).toMatchObject({ reason: 'bad_action' });
        expect(parseConversationReply({ action: 'reply', tone: 'neutral', text: 'Hi', extra: true })).toMatchObject({ reason: 'extra_fields' });
        expect(parseConversationReply({ action: 'reply', tone: 'neutral', text: 'a'.repeat(GREETING_TEXT_MAX + 1) })).toMatchObject({
            reason: 'bad_text'
        });
    });
});
