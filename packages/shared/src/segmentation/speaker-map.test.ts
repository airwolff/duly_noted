import { describe, expect, it } from 'vitest';
import {
  SPEAKER_MAP_SYSTEM_PROMPT,
  formatSpeakerList,
  speakerMapJsonSchema,
  speakerMapOutputSchema,
  verifySpeakerMap,
  type SpeakerMapOutput,
} from './speaker-map.js';
import { buildTTokenInput, type Utterance } from './t-tokens.js';

function lines(rows: [string, string][]): Utterance[] {
  return rows.map(([speaker, text], i) => ({
    start: i * 1000,
    end: i * 1000 + 900,
    text,
    speaker,
  }));
}

// Invented meeting. B chairs, A is the town manager, C a member, D a resident.
const MEETING = lines([
  ['B', 'I call this meeting of the select board to order.'], // T0
  ['B', "I'm Marigold Pettibone, chair of the board."], // T1
  ['B', "Let's take the roll."], // T2
  ['B', 'Todd?'], // T3
  ['A', 'Here.'], // T4
  ['B', 'Ferris?'], // T5
  ['C', 'Present.'], // T6
  ['B', "Next is the town manager's report. Go ahead."], // T7
  ['A', 'Thank you. The paving bids came in this week.'], // T8
  ['D', 'Opal Quince, Birch Lane. I have a question about the paving.'], // T9
  ['C', 'I move we accept the low bid.'], // T10
]);

type Entry = SpeakerMapOutput['speakers'][number];

function out(...speakers: Entry[]): SpeakerMapOutput {
  return { speakers };
}

const TODD_ROLL_CALL: Entry = {
  label: 'A',
  role: null,
  name: 'Todd',
  evidence: [{ token: '[T3]', quote: 'Todd?' }],
};

describe('verifySpeakerMap: keeps entries with verified evidence', () => {
  it('keeps a name from a roll call answered on the next line', () => {
    expect(verifySpeakerMap(out(TODD_ROLL_CALL), MEETING)).toEqual({
      A: { role: null, name: 'Todd' },
    });
  });

  it('matches quotes case-insensitively with whitespace collapsed', () => {
    const entry: Entry = {
      ...TODD_ROLL_CALL,
      evidence: [{ token: '[T1]', quote: "i'm   MARIGOLD pettibone,\nchair" }],
      label: 'B',
      role: 'Chair',
      name: 'Marigold Pettibone',
    };
    expect(verifySpeakerMap(out(entry), MEETING)).toEqual({
      B: { role: 'Chair', name: 'Marigold Pettibone' },
    });
  });

  it('keeps a self-introduction on the speaker’s own line', () => {
    const entry: Entry = {
      label: 'D',
      role: null,
      name: 'Opal Quince',
      evidence: [{ token: '[T9]', quote: 'Opal Quince, Birch Lane' }],
    };
    expect(verifySpeakerMap(out(entry), MEETING)).toEqual({
      D: { role: null, name: 'Opal Quince' },
    });
  });

  it('keeps a role the chair calls on just before that speaker, ignoring a possessive', () => {
    const entry: Entry = {
      label: 'A',
      role: 'Town Manager',
      name: 'Todd',
      evidence: [
        { token: '[T3]', quote: 'Todd' },
        { token: '[T7]', quote: "the town manager's report" },
      ],
    };
    expect(verifySpeakerMap(out(entry), MEETING)).toEqual({
      A: { role: 'Town Manager', name: 'Todd' },
    });
  });

  it('accepts evidence exactly two lines before the speaker', () => {
    const utterances = lines([
      ['B', 'Wren, your report please.'],
      ['B', 'Whenever you are ready.'],
      ['E', 'Thanks. The library roof is done.'],
    ]);
    const entry: Entry = {
      label: 'E',
      role: null,
      name: 'Wren',
      evidence: [{ token: '[T0]', quote: 'Wren, your report' }],
    };
    expect(verifySpeakerMap(out(entry), utterances)).toEqual({ E: { role: null, name: 'Wren' } });
  });

  it('ignores the stopwords "the", "of" and "a" in a role', () => {
    const entry: Entry = {
      label: 'B',
      role: 'The Chair of the Board',
      name: null,
      evidence: [{ token: '[T1]', quote: 'chair of the board' }],
    };
    expect(verifySpeakerMap(out(entry), MEETING)).toEqual({
      B: { role: 'The Chair of the Board', name: null },
    });
  });

  it('keeps several labels together', () => {
    const chair: Entry = {
      label: 'B',
      role: 'Chair',
      name: null,
      evidence: [{ token: '[T1]', quote: 'chair of the board' }],
    };
    const ferris: Entry = {
      label: 'C',
      role: null,
      name: 'Ferris',
      evidence: [{ token: '[T5]', quote: 'Ferris?' }],
    };
    expect(verifySpeakerMap(out(TODD_ROLL_CALL, chair, ferris), MEETING)).toEqual({
      A: { role: null, name: 'Todd' },
      B: { role: 'Chair', name: null },
      C: { role: null, name: 'Ferris' },
    });
  });
});

describe('verifySpeakerMap: drops anything that fails a check', () => {
  it('drops a quote that is not in the line', () => {
    const entry: Entry = { ...TODD_ROLL_CALL, evidence: [{ token: '[T4]', quote: 'Todd' }] };
    expect(verifySpeakerMap(out(entry), MEETING)).toEqual({});
  });

  it('drops evidence more than two lines before the speaker', () => {
    // T3 is B's line; C first speaks at T6, three lines later.
    const entry: Entry = {
      label: 'C',
      role: null,
      name: 'Todd',
      evidence: [{ token: '[T3]', quote: 'Todd?' }],
    };
    expect(verifySpeakerMap(out(entry), MEETING)).toEqual({});
  });

  it('drops evidence on a line after the speaker', () => {
    const entry: Entry = {
      label: 'A',
      role: null,
      name: 'Ferris',
      evidence: [{ token: '[T5]', quote: 'Ferris?' }],
    };
    // T5 is B's; A speaks at T4 (before) and T8 (three after).
    expect(verifySpeakerMap(out(entry), MEETING)).toEqual({});
  });

  it('drops a name with a word missing from the quotes, keeping a verified role', () => {
    const entry: Entry = {
      label: 'A',
      role: 'Town Manager',
      name: 'Todd Barnaby',
      evidence: [
        { token: '[T3]', quote: 'Todd?' },
        { token: '[T7]', quote: "town manager's report" },
      ],
    };
    expect(verifySpeakerMap(out(entry), MEETING)).toEqual({
      A: { role: 'Town Manager', name: null },
    });
  });

  it('drops a label that never speaks', () => {
    const entry: Entry = { ...TODD_ROLL_CALL, label: 'Z' };
    expect(verifySpeakerMap(out(entry), MEETING)).toEqual({});
  });

  it('drops a label that appears twice in the output, keeping the others', () => {
    const again: Entry = {
      label: 'A',
      role: 'Town Manager',
      name: null,
      evidence: [{ token: '[T7]', quote: 'town manager' }],
    };
    const ferris: Entry = {
      label: 'C',
      role: null,
      name: 'Ferris',
      evidence: [{ token: '[T5]', quote: 'Ferris' }],
    };
    expect(verifySpeakerMap(out(TODD_ROLL_CALL, again, ferris), MEETING)).toEqual({
      C: { role: null, name: 'Ferris' },
    });
  });

  it('drops a role inferred with no evidence', () => {
    const entry: Entry = { label: 'C', role: 'Treasurer', name: null, evidence: [] };
    expect(verifySpeakerMap(out(entry), MEETING)).toEqual({});
  });

  it('drops a role whose words are not in the evidence', () => {
    const entry: Entry = {
      label: 'D',
      role: 'Resident',
      name: null,
      evidence: [{ token: '[T9]', quote: 'Birch Lane' }],
    };
    expect(verifySpeakerMap(out(entry), MEETING)).toEqual({});
  });

  it('drops malformed and out-of-range tokens and empty quotes', () => {
    for (const evidence of [
      { token: '[T99]', quote: 'Todd' },
      { token: 'T3', quote: 'Todd' },
      { token: '[T3]', quote: '   ' },
    ]) {
      expect(verifySpeakerMap(out({ ...TODD_ROLL_CALL, evidence: [evidence] }), MEETING)).toEqual(
        {},
      );
    }
  });

  it('drops a role made only of stopwords', () => {
    const entry: Entry = {
      label: 'B',
      role: 'the',
      name: null,
      evidence: [{ token: '[T1]', quote: 'chair of the board' }],
    };
    expect(verifySpeakerMap(out(entry), MEETING)).toEqual({});
  });

  it('drops a name or role carrying characters that could break a transcript line', () => {
    const entry: Entry = {
      label: 'A',
      role: null,
      name: 'Todd):',
      evidence: [{ token: '[T3]', quote: 'Todd?' }],
    };
    expect(verifySpeakerMap(out(entry), MEETING)).toEqual({});
  });
});

describe('buildTTokenInput with a speaker map', () => {
  it('renders the verified identity in parentheses after the speaker letter', () => {
    const map = verifySpeakerMap(
      out(TODD_ROLL_CALL, {
        label: 'B',
        role: 'Chair',
        name: null,
        evidence: [{ token: '[T1]', quote: 'chair' }],
      }),
      MEETING,
    );
    const rendered = buildTTokenInput(MEETING, map).text.split('\n');
    expect(rendered[4]).toBe('[T4] A (Todd): Here.');
    expect(rendered[1]).toBe("[T1] B (Chair): I'm Marigold Pettibone, chair of the board.");
    expect(rendered[6]).toBe('[T6] C: Present.');
  });

  it('renders role then name when both exist', () => {
    const rendered = buildTTokenInput(MEETING, {
      A: { role: 'Town Manager', name: 'Todd' },
    }).text.split('\n');
    expect(rendered[8]).toBe(
      '[T8] A (Town Manager, Todd): Thank you. The paving bids came in this week.',
    );
  });

  it('is unchanged with an empty map', () => {
    expect(buildTTokenInput(MEETING, {})).toEqual(buildTTokenInput(MEETING));
  });
});

describe('formatSpeakerList', () => {
  it('lists identified speakers by letter', () => {
    expect(
      formatSpeakerList({
        C: { role: null, name: 'Ferris' },
        A: { role: 'Town Manager', name: 'Todd' },
        B: { role: 'Chair', name: null },
      }),
    ).toBe('A = Town Manager (Todd); B = Chair; C = Ferris');
  });

  it('is empty for an empty map', () => {
    expect(formatSpeakerList({})).toBe('');
  });
});

describe('speaker-map schemas', () => {
  it('parses the model output shape', () => {
    expect(speakerMapOutputSchema.parse(out(TODD_ROLL_CALL))).toEqual(out(TODD_ROLL_CALL));
  });

  it('rejects an entry without evidence or with a missing role', () => {
    expect(() =>
      speakerMapOutputSchema.parse({ speakers: [{ label: 'A', role: null, name: 'Todd' }] }),
    ).toThrow();
    expect(() =>
      speakerMapOutputSchema.parse({ speakers: [{ label: 'A', name: 'Todd', evidence: [] }] }),
    ).toThrow();
  });

  it('declares every field required and no extra properties', () => {
    const item = speakerMapJsonSchema.properties.speakers.items;
    expect(speakerMapJsonSchema.required).toEqual(['speakers']);
    expect(speakerMapJsonSchema.additionalProperties).toBe(false);
    expect(item.required).toEqual(['label', 'role', 'name', 'evidence']);
    expect(item.additionalProperties).toBe(false);
    expect(item.properties.evidence.items.required).toEqual(['token', 'quote']);
    expect(item.properties.evidence.items.additionalProperties).toBe(false);
  });
});

describe('SPEAKER_MAP_SYSTEM_PROMPT', () => {
  it.each([
    'only from explicit evidence',
    'roll call',
    'introduces themselves',
    'addressed by name or role',
    'calls on a role',
    'Never infer a role or a name from what someone says or how they talk.',
    'return null for both role and name',
    'the exact words',
    'Unknown is fine.',
    'Most residents will be unknown.',
  ])('contains %j', (phrase) => {
    expect(SPEAKER_MAP_SYSTEM_PROMPT).toContain(phrase);
  });
});
