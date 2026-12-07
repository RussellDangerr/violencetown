// autoplay-whole-game.test.js — the whole-game run (plans/aw1-whole-game-autoplay.md).
//
// The run itself needs Chrome (npm run autoplay:check). What node can check:
// the player's new goal fields and its resist rule, and that every map, NPC,
// talk choice and claim spot the script names is real.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { decide, goalDone, FIGHTER, PLAYER } from '../game/autoplay/player.js';
import { SCRIPTS } from '../game/autoplay/run.js';
import { ROUTES } from '../game/autoplay/route.js';
import { ACT2_QUESTS } from '../game/quests.js';
import { SLOTS } from '../game/slots.js';
import { DIALOGUES } from '../game/dialogue.js';

const map = (f) => JSON.parse(readFileSync(new URL(`../game/${f}`, import.meta.url), 'utf8'));

// A game as the player sees it (the shape autoplay-player.test.js uses), plus anchors.
function view({ rows, player, enemies = [], mapUrl = 'town-map.json', transitions = [], anchors = [],
                inventory = [], mp = 0, spells = [] }) {
    return {
        mapUrl, width: rows[0].length, height: rows.length, player, hp: 100, maxHp: 100, canEat: false,
        mp, spells, throwRange: 0, canDrink: false,
        canAim: () => true,
        isWalkable: (x, y) => rows[y]?.[x] === '.',
        tileAt: (x, y) => (rows[y]?.[x] === '.' ? 1 : 0),
        transitions, anchors, enemies, items: [], inventory, containers: [],
        targetIdAt: () => null,
        seenAt: () => 'NONE',
    };
}

describe('goal fields for the whole game', () => {
    test('via: a reach goal walks to the given tiles, not to an exit', () => {
        const v = view({ rows: ['.....', '.....', '.....'], player: { x: 2, y: 2 },
                         transitions: [{ x: 4, y: 2, toMap: 'canyon-map.json' }] });
        const a = decide(v, [{ reach: 'canyon-map.json', via: [{ x: 2, y: 0 }] }], FIGHTER);
        assert.deepEqual(a, { kind: 'step', dir: 'up' });
    });

    test('an anchor: with no exit to that map, it walks beside the anchor and bumps into it', () => {
        // The anchor is rock at (2,0); the only open tile beside it is (2,1).
        const rows = ['.....', '.....', '.....'].map((r, y) => (y === 0 ? '##.##'.replace('.', '#') : r));
        const anchors = [{ x: 2, y: 0, toMap: 'downtown-map.json' }];
        const far = decide(view({ rows, player: { x: 2, y: 2 }, anchors }), [{ reach: 'downtown-map.json' }], FIGHTER);
        assert.deepEqual(far, { kind: 'step', dir: 'up' }, 'walks toward the anchor');
        const beside = decide(view({ rows, player: { x: 2, y: 1 }, anchors }), [{ reach: 'downtown-map.json' }], FIGHTER);
        assert.deepEqual(beside, { kind: 'step', dir: 'up' }, 'steps into the rock to climb');
    });

    test('an exit to the map wins over an anchor to it', () => {
        const v = view({ rows: ['.....', '.....', '.....'], player: { x: 2, y: 1 },
                         transitions: [{ x: 4, y: 1, toMap: 'downtown-map.json' }],
                         anchors: [{ x: 2, y: 0, toMap: 'downtown-map.json' }] });
        assert.deepEqual(decide(v, [{ reach: 'downtown-map.json' }], FIGHTER), { kind: 'step', dir: 'right' });
    });

    test('a use goal with gives is met once the item is in the bag, and not before', () => {
        const goal = { use: 'claim_factory', map: 'factory-map.json', gives: 'act2_item_b' };
        assert.equal(goalDone(view({ rows: ['.'], player: { x: 0, y: 0 } }), goal), false);
        assert.equal(goalDone(view({ rows: ['.'], player: { x: 0, y: 0 }, inventory: ['act2_item_b'] }), goal), true);
        assert.equal(goalDone(view({ rows: ['.'], player: { x: 0, y: 0 }, inventory: ['act2_item_b'] }), { use: 'car' }), false,
            'a use without gives still waits on the quest');
    });
});

describe('the whole-game player reads resistances', () => {
    const fireball = { key: 'fireball', cost: 12, range: 6, shape: 'burst', type: 'fire' };
    const boss = (resist) => ({ x: 3, y: 0, hp: 100, hostile: true, aware: true, resist, immune: [] });
    const fight = (knobs, resist) => decide(view({ rows: ['.....'], player: { x: 0, y: 0 }, mp: 50, spells: [fireball],
        enemies: [boss(resist)] }), [{ kill: 'frozen.boss', map: 'town-map.json' }], knobs);

    test('it does not cast a spell its target resists', () => {
        assert.notEqual(fight(PLAYER, ['fire']).kind, 'cast');
    });
    test('it still casts what the target does not resist', () => {
        assert.equal(fight(PLAYER, ['cold']).kind, 'cast');
    });
    test('the quest-1 fighter is unchanged: it casts whatever it can (Q1-10)', () => {
        assert.equal(fight(FIGHTER, ['fire']).kind, 'cast');
    });
    test('PLAYER is the fighter plus the one rule', () => {
        assert.deepEqual({ ...PLAYER, readsResist: undefined }, { ...FIGHTER, readsResist: undefined });
        assert.equal(PLAYER.readsResist, true);
        assert.equal(FIGHTER.readsResist, undefined);
    });
});

describe('the game script names only real things', () => {
    const game = SCRIPTS.game;
    const goals = game.steps.flatMap((s) => [...(s.goals || []), ...(s.hops || [])]);

    test('it is a steps script played by the resist-reading player, retrying after deaths', () => {
        assert.ok(Array.isArray(game.steps) && game.steps.length > 10);
        assert.equal(game.knobs, PLAYER);
        assert.equal(game.retry, true);
    });

    test('step labels are unique, so each is its own stage', () => {
        const labels = game.steps.map((s) => s.label);
        assert.equal(new Set(labels).size, labels.length);
    });

    test('quest 1 is played by the quest route', () => {
        assert.equal(game.steps[0].route, 'fix_car');
        assert.ok(ROUTES.fix_car);
    });

    test('every map it walks to or fights on exists', () => {
        for (const g of goals) {
            const f = g.reach || g.map;
            assert.doesNotThrow(() => map(f), `${f} is a map`);
        }
    });

    test('the bridge mouth tiles are on Town row 0, where _doMove plays the crossing', () => {
        const bridge = game.steps.find((s) => s.label === 'bridge').goals[0];
        assert.ok(bridge.via.length > 0);
        for (const t of bridge.via) assert.ok(t.y === 0 && t.x >= 14 && t.x <= 19, `${t.x},${t.y}`);
    });

    test('each Act 2 zone has a boss step on its slot and a claim step that gives the slot\'s item', () => {
        for (const zone of ['FACTORY', 'CARNIVAL', 'GRAVEYARD']) {
            const q = ACT2_QUESTS[zone];
            const key = zone.toLowerCase();
            const boss = game.steps.find((s) => s.label === `${key}_boss`);
            const claim = game.steps.find((s) => s.label === `${key}_claim`);
            assert.equal(boss.goals[0].kill, q.slot);
            assert.equal(claim.goals[0].use, q.claimId);
            assert.equal(claim.goals[0].gives, SLOTS[q.slot].requiredDrop);
            const spots = (map(q.map).examinables || []).map((e) => e.id);
            assert.ok(spots.includes(q.claimId), `${q.claimId} is on ${q.map}`);
        }
    });

    test('the people it talks to stand where it looks for them, and offer the choice it picks', () => {
        const talks = game.steps.filter((s) => s.talk);
        assert.deepEqual(talks.map((s) => s.talk.npc), ['pike', 'bank-financier']);
        const npc = (file, id) => map(file).enemies.find((e) => e.id === id);
        assert.equal(npc('canyon-map.json', 'pike').dialogueId, 'pike');
        assert.equal(npc('bank-map.json', 'bank-financier').dialogueId, 'banker');
        assert.ok(DIALOGUES.pike.choices.some((c) => c.id === 'deal'));
        assert.ok(DIALOGUES.banker.choices.some((c) => c.id === 'deliver'));
    });

    test('the Canyon climb it bumps is an anchor to Downtown that wants the hook', () => {
        const a = map('canyon-map.json').anchors.find((x) => x.toMap === 'downtown-map.json');
        assert.ok(a);
        assert.equal(a.requires, 'grappling_hook');
    });

    test('the frozen boss drops the ice cone the delivery needs', () => {
        assert.equal(SLOTS['frozen.boss'].requiredDrop, 'tigers_blood_ice_cone');
    });

    test('autoplay:check covers the game script (ruling AW1R1 a)', () => {
        const src = readFileSync(new URL('../tools/autoplay.mjs', import.meta.url), 'utf8');
        assert.match(src, /\{ script: 'game' \}/);
    });
});
