import { describe, expect, it } from 'vitest';
import {
  CALL_ON_CUE,
  CALL_ON_FILLERS,
  CALL_ON_LEAD_INS,
  CALL_ON_REJECT,
  READ_ALOUD_CUE,
  SELF_ID_CUE,
  SPEAKER_MAP_SYSTEM_PROMPT,
  formatSpeakerList,
  speakerMapJsonSchema,
  speakerMapOutputSchema,
  verifySpeakerMap,
  type SpeakerMapOutput,
} from './speaker-map.js';
import { EXECUTIVE_SESSION_PLACEHOLDER } from './executive-session.js';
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
  ['B', "Thank you. Next is the Town Manager's report."], // T7
  ['A', 'Thank you. The paving bids came in this week.'], // T8
  ['D', 'My name is Opal Quince. I live on Birch Lane.'], // T9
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

/** verifySpeakerMap for one entry over the given lines. */
function check(rows: [string, string][], entry: Entry): ReturnType<typeof verifySpeakerMap> {
  return verifySpeakerMap(out(entry), lines(rows));
}

function claim(
  label: string,
  name: string | null,
  role: string | null,
  ...evidence: [number, string][]
): Entry {
  return {
    label,
    name,
    role,
    evidence: evidence.map(([t, quote]) => ({ token: `[T${t}]`, quote })),
  };
}

describe('verifySpeakerMap: keeps entries with verified evidence', () => {
  it('keeps a name from a roll call answered on the next line', () => {
    expect(verifySpeakerMap(out(TODD_ROLL_CALL), MEETING)).toEqual({
      A: { role: null, name: 'Todd' },
    });
  });

  it('matches quotes case-insensitively with whitespace collapsed', () => {
    const entry = claim('B', 'Marigold Pettibone', 'Chair of the Board', [
      1,
      "i'm   MARIGOLD pettibone,\nchair OF the board",
    ]);
    expect(verifySpeakerMap(out(entry), MEETING)).toEqual({
      B: { role: 'Chair of the Board', name: 'Marigold Pettibone' },
    });
  });

  it('keeps a self-introduction by name on the speaker’s own line', () => {
    const entry = claim('D', 'Opal Quince', null, [9, 'My name is Opal Quince']);
    expect(verifySpeakerMap(out(entry), MEETING)).toEqual({
      D: { role: null, name: 'Opal Quince' },
    });
  });

  it('keeps a name and a role from two entries, each fully supported by one', () => {
    const entry = claim('A', 'Todd', 'Town Manager', [3, 'Todd'], [7, "the town manager's report"]);
    expect(verifySpeakerMap(out(entry), MEETING)).toEqual({
      A: { role: 'Town Manager', name: 'Todd' },
    });
  });

  it('accepts a call-on two lines before the speaker when only the caller speaks in between', () => {
    const rows: [string, string][] = [
      ['B', 'The library is next. Wren?'],
      ['B', 'Whenever you are ready.'],
      ['E', 'Thanks. The library roof is done.'],
    ];
    expect(check(rows, claim('E', 'Wren', null, [0, 'Wren?']))).toEqual({
      E: { role: null, name: 'Wren' },
    });
  });

  it('ignores "the" in a role and keeps "of" when the run says it', () => {
    const entry = claim('B', 'Marigold Pettibone', 'The Chair of the Board', [
      1,
      "I'm Marigold Pettibone, chair of the board",
    ]);
    expect(verifySpeakerMap(out(entry), MEETING)).toEqual({
      B: { role: 'The Chair of the Board', name: 'Marigold Pettibone' },
    });
  });

  it('keeps several labels together', () => {
    const chair = claim('B', 'Marigold Pettibone', 'Chair of the Board', [
      1,
      "I'm Marigold Pettibone, chair of the board",
    ]);
    const ferris = claim('C', 'Ferris', null, [5, 'Ferris?']);
    expect(verifySpeakerMap(out(TODD_ROLL_CALL, chair, ferris), MEETING)).toEqual({
      A: { role: null, name: 'Todd' },
      B: { role: 'Chair of the Board', name: 'Marigold Pettibone' },
      C: { role: null, name: 'Ferris' },
    });
  });
});

describe('verifySpeakerMap: drops anything that fails a check', () => {
  it('drops a quote that is not in the line', () => {
    const entry: Entry = { ...TODD_ROLL_CALL, evidence: [{ token: '[T4]', quote: 'Todd' }] };
    expect(verifySpeakerMap(out(entry), MEETING)).toEqual({});
  });

  it('drops a call-on that another speaker answers first', () => {
    // T3 is B's "Todd?"; A answers at T4, and C first speaks at T6.
    expect(verifySpeakerMap(out(claim('C', 'Todd', null, [3, 'Todd?'])), MEETING)).toEqual({});
  });

  it('drops evidence on a line after the speaker', () => {
    // T5 is B's; A speaks at T4 (before) and T8 (three after).
    expect(verifySpeakerMap(out(claim('A', 'Ferris', null, [5, 'Ferris?'])), MEETING)).toEqual({});
  });

  it('drops a label whose call-on gives a different exact name than the claim', () => {
    // "Todd?" gives exactly {todd}, not the claimed "Todd Barnaby".
    const entry = claim(
      'A',
      'Todd Barnaby',
      'Town Manager',
      [3, 'Todd?'],
      [7, "town manager's report"],
    );
    expect(verifySpeakerMap(out(entry), MEETING)).toEqual({});
  });

  it('drops a label that never speaks', () => {
    const entry: Entry = { ...TODD_ROLL_CALL, label: 'Z' };
    expect(verifySpeakerMap(out(entry), MEETING)).toEqual({});
  });

  it('drops a label that appears twice in the output, keeping the others', () => {
    const again = claim('A', null, 'Town Manager', [7, "town manager's report"]);
    const ferris = claim('C', 'Ferris', null, [5, 'Ferris']);
    expect(verifySpeakerMap(out(TODD_ROLL_CALL, again, ferris), MEETING)).toEqual({
      C: { role: null, name: 'Ferris' },
    });
  });

  it('drops a role inferred with no evidence', () => {
    expect(verifySpeakerMap(out(claim('C', null, 'Treasurer')), MEETING)).toEqual({});
  });

  it('drops a role whose words are not in the evidence', () => {
    const entry = claim('D', null, 'Resident', [9, 'My name is Opal Quince']);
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
    const entry = claim('B', null, 'the', [1, "I'm Marigold Pettibone, chair of the board"]);
    expect(verifySpeakerMap(out(entry), MEETING)).toEqual({});
  });

  it('drops a name or role carrying characters that could break a transcript line', () => {
    expect(verifySpeakerMap(out(claim('A', 'Todd):', null, [3, 'Todd?'])), MEETING)).toEqual({});
  });
});

describe('verifySpeakerMap: self-identification', () => {
  it('exports the cue, anchored at the start of the quote', () => {
    for (const cue of ["I'm", 'Im', 'I am', 'my name is', 'this is']) {
      expect(SELF_ID_CUE.test(`${cue} Todd`)).toBe(true);
    }
    for (const text of [
      'As the chair',
      'as your town manager',
      'speaking as chair',
      'So I am Todd',
    ]) {
      expect(SELF_ID_CUE.test(text)).toBe(false);
    }
  });

  it.each<[string, [string, string][], Entry]>([
    [
      '"As the chair said, we will vote"',
      [['A', 'As the chair said, we will vote next week.']],
      claim('A', null, 'Chair', [0, 'As the chair said']),
    ],
    [
      '"as your town manager"',
      [['A', 'Speaking to you as your town manager, the roads are done.']],
      claim('A', null, 'Town Manager', [0, 'as your town manager']),
    ],
    [
      '"such as the treasurer"',
      [['A', 'Someone such as the treasurer should sign it.']],
      claim('A', null, 'Treasurer', [0, 'such as the treasurer']),
    ],
    [
      '"This is the town manager\'s recommendation"',
      [['A', "This is the town manager's recommendation."]],
      claim('A', null, 'Town Manager', [0, "This is the town manager's recommendation"]),
    ],
    [
      '"Next, this is the treasurer\'s report"',
      [
        ['B', "Next, this is the treasurer's report."],
        ['C', 'Thanks.'],
      ],
      claim('B', null, 'Treasurer', [0, "this is the treasurer's report"]),
    ],
    [
      '"this is" not at the start of the line',
      [['A', 'Yes, this is Todd.']],
      claim('A', 'Todd', null, [0, 'this is Todd']),
    ],
    [
      '"This is a question for the town manager"',
      [['C', 'This is a question for the town manager.']],
      claim('C', null, 'Town Manager', [0, 'This is a question for the town manager']),
    ],
    [
      '"I\'m the vice chair of the board" as Chair',
      [['A', "I'm the vice chair of the board."]],
      claim('A', null, 'Chair', [0, "I'm the vice chair of the board"]),
    ],
    [
      '"I\'m the vice chair of the board" as Vice Chair',
      [['A', "I'm the vice chair of the board."]],
      claim('A', null, 'Vice Chair', [0, "I'm the vice chair of the board"]),
    ],
    [
      '"I\'m the vice chair" cut short, as Chair',
      [['A', "I'm the vice chair of the board."]],
      claim('A', null, 'Chair', [0, "I'm the vice chair"]),
    ],
    [
      '"I\'m sorry, Tom"',
      [
        ['B', 'Go ahead.'],
        ['A', "I'm sorry, Tom, could you repeat that?"],
      ],
      claim('A', 'Tom', null, [1, "I'm sorry, Tom"]),
    ],
    [
      '"I\'m with Todd"',
      [['A', "I'm with Todd on this one."]],
      claim('A', 'Todd', null, [0, "I'm with Todd"]),
    ],
    [
      '"I am not the chair"',
      [['A', 'I am not the chair, but I think we should.']],
      claim('A', null, 'Chair', [0, 'I am not the chair']),
    ],
    [
      '"I\'m going to mark this" as Mark',
      [['A', "I'm going to mark this as done."]],
      claim('A', 'Mark', null, [0, "I'm going to mark this"]),
    ],
    [
      'a cue after the name',
      [['A', "Todd is great, I'm told."]],
      claim('A', 'Todd', null, [0, "Todd is great, I'm told"]),
    ],
    [
      'a name with no cue ("Thank you, Tom")',
      [
        ['B', 'The budget is next.'],
        ['A', 'Thank you, Tom.'],
      ],
      claim('A', 'Tom', null, [1, 'Thank you, Tom']),
    ],
    [
      'call-on wording on the speaker’s own line',
      [['A', "Next is the town manager's report."]],
      claim('A', null, 'Town Manager', [0, "Next is the town manager's report."]),
    ],
    [
      'a name in the next sentence after the cue',
      [['A', "I'm Todd. Tom is in the back."]],
      claim('A', 'Tom', null, [0, "I'm Todd. Tom is in the back"]),
    ],
    [
      'a quote cut inside a word ("chair-elect")',
      [['A', 'I am the chair-elect.']],
      claim('A', null, 'Chair', [0, 'I am the chair']),
    ],
    [
      'a cue inside another word ("Kim Todd")',
      [['A', 'Kim Todd will speak next.']],
      claim('A', 'Todd', null, [0, 'im Todd']),
    ],
    [
      'two commas in the run',
      [['A', "I'm Todd, the town manager, and the clerk."]],
      claim('A', 'Todd', 'Town Manager', [0, "I'm Todd, the town manager, and the clerk"]),
    ],
    [
      '"I am the treasurer" cut from "…for the library trustees."',
      [['D', 'I am the treasurer for the library trustees.']],
      claim('D', null, 'Treasurer', [0, 'I am the treasurer']),
    ],
    [
      '"I\'m chair" cut from "…of the planning board, and I support this."',
      [['D', "I'm chair of the planning board, and I support this."]],
      claim('D', null, 'Chair', [0, "I'm chair"]),
    ],
    [
      '"I am Todd" cut from "I am Todd Ferris\'s neighbor."',
      [['A', "I am Todd Ferris's neighbor."]],
      claim('A', 'Todd', null, [0, 'I am Todd']),
    ],
    [
      '"Honestly, I\'m frank about this." as Frank',
      [['A', "Honestly, I'm frank about this."]],
      claim('A', 'Frank', null, [0, "I'm frank"]),
    ],
    [
      '"If I\'m the town manager, I\'d fix the road."',
      [['D', "If I'm the town manager, I'd fix the road."]],
      claim('D', null, 'Town Manager', [0, "I'm the town manager"]),
    ],
    [
      '"This is Ferris Pike, our new finance director." on the chair\'s line',
      [
        ['B', 'This is Ferris Pike, our new finance director.'],
        ['C', 'Hello.'],
      ],
      claim('B', 'Ferris Pike', null, [0, 'This is Ferris Pike']),
    ],
    [
      '"This is <name>, <role>" even when both are claimed',
      [
        ['B', 'This is Ferris Pike, finance director.'],
        ['C', 'Hello.'],
      ],
      claim('B', 'Ferris Pike', 'Finance Director', [0, 'This is Ferris Pike, finance director.']),
    ],
    [
      '"This is <name>." followed by more of the line',
      [['B', 'This is Todd. He is our new finance director.']],
      claim('B', 'Todd', null, [0, 'This is Todd']),
    ],
    [
      'a letter read into the record ("My name is…")',
      [['B', 'I will read it into the record. My name is Jane Doe, and I live on Elm Street.']],
      claim('B', 'Jane Doe', null, [0, 'My name is Jane Doe']),
    ],
    [
      'a letter read aloud ("I am the building inspector")',
      [['B', 'The letter reads. I am the building inspector, and I reviewed the plans.']],
      claim('B', null, 'Building Inspector', [0, 'I am the building inspector']),
    ],
    [
      'reported speech ("He called and said. I\'m the town manager…")',
      [['A', "He called and said. I'm the town manager, so do it."]],
      claim('A', null, 'Town Manager', [0, "I'm the town manager"]),
    ],
    [
      'a self-identification asked as a question ("I\'m the chair?")',
      [['A', "Wait, who runs this? I'm the chair?"]],
      claim('A', null, 'Chair', [0, "I'm the chair"]),
    ],
    [
      'a self-identification taken back ("Well, I was until last year.")',
      [['A', "I'm the treasurer. Well, I was until last year."]],
      claim('A', null, 'Treasurer', [0, "I'm the treasurer"]),
    ],
  ])('rejects %s', (_case, rows, entry) => {
    expect(check(rows, entry)).toEqual({});
  });

  it.each<[string, [string, string][], Entry, Record<string, unknown>]>([
    [
      '"I\'m Todd, the town manager." as name and role',
      [['A', "I'm Todd, the town manager. I have three items."]],
      claim('A', 'Todd', 'Town Manager', [0, "I'm Todd, the town manager."]),
      { A: { role: 'Town Manager', name: 'Todd' } },
    ],
    [
      '"My name is Jane Hollis."',
      [['D', 'My name is Jane Hollis. I live on Elm Street.']],
      claim('D', 'Jane Hollis', null, [0, 'My name is Jane Hollis.']),
      { D: { role: null, name: 'Jane Hollis' } },
    ],
    [
      '"This is Todd." as the whole line',
      [['A', 'This is Todd.']],
      claim('A', 'Todd', null, [0, 'This is Todd.']),
      { A: { role: null, name: 'Todd' } },
    ],
    [
      '"I\'m the treasurer."',
      [['C', "I'm the treasurer. The books are balanced."]],
      claim('C', null, 'Treasurer', [0, "I'm the treasurer."]),
      { C: { role: 'Treasurer', name: null } },
    ],
    [
      'a curly apostrophe in the cue',
      [['A', 'I’m Todd, and I have three items.']],
      claim('A', 'Todd', null, [0, 'I’m Todd']),
      { A: { role: null, name: 'Todd' } },
    ],
    [
      '"I\'m Todd, and I have three items." as name',
      [['A', "I'm Todd, and I have three items."]],
      claim('A', 'Todd', null, [0, "I'm Todd"]),
      { A: { role: null, name: 'Todd' } },
    ],
    [
      '"Hi. I\'m Todd, the town manager." after a sentence break',
      [['A', "Hi. I'm Todd, the town manager."]],
      claim('A', 'Todd', 'Town Manager', [0, "I'm Todd, the town manager."]),
      { A: { role: 'Town Manager', name: 'Todd' } },
    ],
    [
      '"I\'m a resident."',
      [['D', "I'm a resident."]],
      claim('D', null, 'Resident', [0, "I'm a resident"]),
      { D: { role: 'Resident', name: null } },
    ],
    [
      "a chair's own introduction followed by a call-on someone else answers",
      [
        ['B', "I'm Marigold Pettibone, chair of the board."],
        ['B', 'Next, board member Ferris?'],
        ['B', 'Go ahead.'],
        ['C', 'Thank you.'],
      ],
      claim('B', 'Marigold Pettibone', 'Chair of the Board', [
        0,
        "I'm Marigold Pettibone, chair of the board",
      ]),
      { B: { role: 'Chair of the Board', name: 'Marigold Pettibone' } },
    ],
  ])('keeps %s', (_case, rows, entry, expected) => {
    expect(check(rows, entry)).toEqual(expected);
  });
});

describe('verifySpeakerMap: call-on', () => {
  it('exports the reject cue, the call-on cue and the fillers', () => {
    for (const text of [
      'thank you',
      'thanks',
      'as he said',
      'she says',
      'mentioned',
      'I agree',
      'agreed',
      'like Todd',
      'per Todd',
    ]) {
      expect(CALL_ON_REJECT.test(text)).toBe(true);
    }
    expect(CALL_ON_REJECT.test('Next item, Todd?')).toBe(false);
    for (const text of [
      'next',
      'go ahead',
      'you have the floor',
      'I recognize',
      "you're up",
      'over to you',
      'your report',
      "the manager's report",
    ]) {
      expect(CALL_ON_CUE.test(text)).toBe(true);
    }
    expect(CALL_ON_CUE.test('Good point, Todd.')).toBe(false);
    expect([...CALL_ON_LEAD_INS].sort()).toEqual(
      ["we'll", 'we', 'will', 'move', 'moving', 'on', 'to', 'now', 'turn', "let's", 'go'].sort(),
    );
    for (const text of [
      'read',
      'reads',
      'reading',
      'letter',
      'writes',
      'wrote',
      'quote',
      'quoting',
      'record',
    ]) {
      expect(READ_ALOUD_CUE.test(`I will ${text} it`)).toBe(true);
    }
    expect(READ_ALOUD_CUE.test('Hi, everyone.')).toBe(false);
    expect([...CALL_ON_FILLERS].sort()).toEqual(
      [
        'next',
        'is',
        'item',
        'up',
        'the',
        'our',
        'your',
        'mr',
        'mrs',
        'ms',
        'dr',
        'madam',
        'please',
        'report',
      ].sort(),
    );
  });

  it.each<[string, [string, string][], Entry]>([
    [
      'a thank-you to the previous speaker ("Thank you, Mr. Pike.")',
      [
        ['C', 'That is my comment.'],
        ['B', 'Thank you, Mr. Pike.'],
        ['D', 'Hi, about the culvert.'],
      ],
      claim('D', 'Mr. Pike', null, [1, 'Thank you, Mr. Pike.']),
    ],
    [
      'Tom from "Thanks Tom, next item, Todd?"',
      [
        ['B', 'Thanks Tom, next item, Todd?'],
        ['A', 'Sure.'],
      ],
      claim('A', 'Tom', null, [0, 'Thanks Tom']),
    ],
    [
      'Tom from unpunctuated "thanks tom next is the budget todd"',
      [
        ['B', 'thanks tom next is the budget todd'],
        ['A', 'Sure.'],
      ],
      claim('A', 'Tom', null, [0, 'thanks tom']),
    ],
    [
      'Todd from unpunctuated "thanks tom next is the budget todd"',
      [
        ['B', 'thanks tom next is the budget todd'],
        ['A', 'Sure.'],
      ],
      claim('A', 'Todd', null, [0, 'the budget todd']),
    ],
    [
      'Tom across the "Main St." sentence break',
      [
        ['B', 'Thanks Tom from Main St. Next item Todd?'],
        ['A', 'Sure.'],
      ],
      claim('A', 'Tom', null, [0, 'Tom from Main St. Next item Todd?']),
    ],
    [
      'a reference ("I agree, as the town manager said.")',
      [
        ['C', 'I agree, as the town manager said.'],
        ['A', 'Yes.'],
      ],
      claim('A', null, 'Town Manager', [0, 'as the town manager said']),
    ],
    [
      'a name earlier in the last sentence than its last comma',
      [
        ['B', 'Todd, we will hear the treasurer first, then the clerk.'],
        ['A', 'Okay.'],
      ],
      claim('A', 'Todd', null, [0, 'Todd']),
    ],
    [
      'closing words with extra words',
      [
        [
          'B',
          'Todd has the floor for the next part and after that we will hear from the planning board',
        ],
        ['A', 'Thank you.'],
      ],
      claim('A', 'Todd', null, [0, 'Todd has the floor']),
    ],
    [
      'a call-on another speaker answers first',
      [
        ['B', 'Todd?'],
        ['C', 'He stepped out.'],
        ['A', 'I am back now.'],
      ],
      claim('A', 'Todd', null, [0, 'Todd?']),
    ],
    [
      '"Thank you. Mr. Pike."',
      [
        ['C', 'That is all.'],
        ['B', 'Thank you. Mr. Pike.'],
        ['D', 'About the culvert.'],
      ],
      claim('D', 'Mr. Pike', null, [1, 'Mr. Pike']),
    ],
    [
      '"Thanks. Todd."',
      [
        ['A', 'That is all.'],
        ['B', 'Thanks. Todd.'],
        ['D', 'About the culvert.'],
      ],
      claim('D', 'Todd', null, [1, 'Todd']),
    ],
    [
      '"Great, appreciate it, Mr. Pike."',
      [
        ['C', 'Done.'],
        ['B', 'Great, appreciate it, Mr. Pike.'],
        ['D', 'Hi.'],
      ],
      claim('D', 'Mr. Pike', null, [1, 'Mr. Pike']),
    ],
    [
      '"Appreciate it, Todd."',
      [
        ['A', 'Done.'],
        ['B', 'Appreciate it, Todd.'],
        ['D', 'Hi.'],
      ],
      claim('D', 'Todd', null, [1, 'Todd']),
    ],
    [
      '"Good point, Todd."',
      [
        ['A', 'We should wait.'],
        ['B', 'Good point, Todd.'],
        ['D', 'I disagree.'],
      ],
      claim('D', 'Todd', null, [1, 'Todd']),
    ],
    [
      '"Okay, very good, Todd."',
      [
        ['A', 'Done.'],
        ['B', 'Okay, very good, Todd.'],
        ['D', 'Next.'],
      ],
      claim('D', 'Todd', null, [1, 'Todd']),
    ],
    [
      '"Welcome back, Todd."',
      [
        ['A', 'Sorry I am late.'],
        ['B', 'Welcome back, Todd.'],
        ['D', 'Next.'],
      ],
      claim('D', 'Todd', null, [1, 'Todd']),
    ],
    [
      '"Thanks, great job, Todd."',
      [
        ['A', 'Done.'],
        ['B', 'Thanks, great job, Todd.'],
        ['D', 'Next.'],
      ],
      claim('D', 'Todd', null, [1, 'Todd']),
    ],
    [
      '"Thank you so much, that was helpful, Mr. Pike."',
      [
        ['C', 'Done.'],
        ['B', 'Thank you so much, that was helpful, Mr. Pike.'],
        ['D', 'Hi.'],
      ],
      claim('D', 'Mr. Pike', null, [1, 'Mr. Pike']),
    ],
    [
      '"As the town manager noted."',
      [
        ['C', 'As the town manager noted.'],
        ['A', 'Yes.'],
      ],
      claim('A', null, 'Town Manager', [0, 'the town manager']),
    ],
    [
      '"I second Todd\'s motion."',
      [
        ['C', "I second Todd's motion."],
        ['B', 'All in favor?'],
        ['D', 'Aye.'],
      ],
      claim('D', 'Todd', null, [0, "Todd's motion"]),
    ],
    [
      '"Motion by Todd, second by Ferris."',
      [
        ['B', 'Motion by Todd, second by Ferris.'],
        ['B', 'All in favor?'],
        ['D', 'Aye.'],
      ],
      claim('D', 'Ferris', null, [0, 'second by Ferris']),
    ],
    [
      '"Todd\'s right."',
      [
        ['C', "Todd's right."],
        ['D', 'I agree.'],
      ],
      claim('D', 'Todd', null, [0, "Todd's right"]),
    ],
    [
      '"Back to Todd\'s question."',
      [
        ['B', "Back to Todd's question."],
        ['D', 'Sure.'],
      ],
      claim('D', 'Todd', null, [0, "Todd's question"]),
    ],
    [
      '"Any comments, Todd or Ferris?" as "Todd Ferris"',
      [
        ['B', 'Any comments, Todd or Ferris?'],
        ['A', 'No.'],
      ],
      claim('A', 'Todd Ferris', null, [0, 'Todd or Ferris?']),
    ],
    [
      '"Questions from Todd Pike or Ferris?" as "Ferris Pike"',
      [
        ['B', 'Questions from Todd Pike or Ferris?'],
        ['A', 'No.'],
      ],
      claim('A', 'Ferris Pike', null, [0, 'Todd Pike or Ferris?']),
    ],
    [
      '"Next, the assistant town manager." as Town Manager',
      [
        ['B', 'Next, the assistant town manager.'],
        ['A', 'Thanks.'],
      ],
      claim('A', null, 'Town Manager', [0, 'the assistant town manager']),
    ],
    [
      '"Over to you, vice chair." as Chair',
      [
        ['B', 'Over to you, vice chair.'],
        ['A', 'Thanks.'],
      ],
      claim('A', null, 'Chair', [0, 'vice chair']),
    ],
    [
      '"Next, the planning board chair." as Chair',
      [
        ['B', 'Next, the planning board chair.'],
        ['A', 'Thanks.'],
      ],
      claim('A', null, 'Chair', [0, 'the planning board chair']),
    ],
    [
      'Tom from "good job tom next item todd"',
      [
        ['B', 'good job tom next item todd'],
        ['A', 'Sure.'],
      ],
      claim('A', 'Tom', null, [0, 'tom']),
    ],
    [
      'Todd from "good job tom next item todd"',
      [
        ['B', 'good job tom next item todd'],
        ['A', 'Sure.'],
      ],
      claim('A', 'Todd', null, [0, 'next item todd']),
    ],
    [
      'a cue inside an acknowledgment ("Nice work on your report, Todd.")',
      [
        ['A', 'That concludes my report.'],
        ['B', 'Nice work on your report, Todd.'],
        ['C', 'I have a question.'],
      ],
      claim('C', 'Todd', null, [1, 'Todd']),
    ],
    [
      'a cue inside an acknowledgment ("Appreciate your report, Mr. Pike.")',
      [
        ['A', 'Done.'],
        ['B', 'Appreciate your report, Mr. Pike.'],
        ['C', 'Quick question.'],
      ],
      claim('C', 'Mr. Pike', null, [1, 'Mr. Pike']),
    ],
    [
      'a cue inside a reply ("We will take that up next, Todd.")',
      [
        ['A', 'Can we discuss the road?'],
        ['B', 'We will take that up next, Todd.'],
        ['C', 'On the road issue.'],
      ],
      claim('C', 'Todd', null, [1, 'Todd']),
    ],
    [
      'a cue inside a reply with no comma ("We will take that up next Todd.")',
      [
        ['A', 'Can we discuss the road?'],
        ['B', 'We will take that up next Todd.'],
        ['C', 'On the road issue.'],
      ],
      claim('C', 'Todd', null, [1, 'Todd']),
    ],
    [
      'a cue inside an acknowledgment ("I recognize that concern, Todd.")',
      [
        ['A', 'I am worried.'],
        ['B', 'I recognize that concern, Todd.'],
        ['C', 'Me too.'],
      ],
      claim('C', 'Todd', null, [1, 'Todd']),
    ],
    [
      'a cue inside an instruction ("Go ahead and send it, Todd.")',
      [
        ['A', 'Shall I send it?'],
        ['B', 'Go ahead and send it, Todd.'],
        ['C', 'Moving on.'],
      ],
      claim('C', 'Todd', null, [1, 'Todd']),
    ],
    [
      'a back-channel reply before another speaker answers',
      [
        ['F', 'How does the second week look for you, Max?'],
        ['A', 'Yeah.'],
        ['E', 'Well, it depends on whether we meet twice.'],
      ],
      claim('A', 'Max', null, [0, 'Max?']),
    ],
    [
      'a two-word back-channel reply before another speaker answers',
      [
        ['F', 'Next, Max?'],
        ['A', 'Mm, okay.'],
        ['E', 'Thanks, I have two items tonight.'],
      ],
      claim('A', 'Max', null, [0, 'Max?']),
    ],
    [
      'a redacted executive-session line as the answer',
      [
        ['B', 'Todd?'],
        ['A', EXECUTIVE_SESSION_PLACEHOLDER],
      ],
      claim('A', 'Todd', null, [0, 'Todd?']),
    ],
    [
      'a roll call answered by someone speaking about the person',
      [
        ['B', 'Mr. Pike?'],
        ['C', 'He is absent tonight.'],
      ],
      claim('C', 'Mr. Pike', null, [0, 'Mr. Pike?']),
    ],
    [
      'a report read by someone else',
      [
        ['B', "Next, the treasurer's report."],
        ['C', 'She could not be here, so I will read it.'],
      ],
      claim('C', null, 'Treasurer', [0, "the treasurer's report"]),
    ],
    [
      'an agenda item named after an applicant, answered by their representative',
      [
        ['B', 'Next item, Johnson?'],
        ['C', 'I represent the Johnsons.'],
      ],
      claim('C', 'Johnson', null, [0, 'Johnson?']),
    ],
    [
      'a question to the room ending in a name ("Any questions, Todd?")',
      [
        ['A', 'That is all.'],
        ['B', 'Any questions, Todd?'],
        ['C', 'Yes, one.'],
      ],
      claim('C', 'Todd', null, [1, 'Todd?']),
    ],
  ])('rejects %s', (_case, rows, entry) => {
    expect(check(rows, entry)).toEqual({});
  });

  it.each<[string, [string, string][], Entry, Record<string, unknown>]>([
    [
      '"Todd?" then A',
      [
        ['B', 'Todd?'],
        ['A', 'Here.'],
      ],
      claim('A', 'Todd', null, [0, 'Todd?']),
      { A: { role: null, name: 'Todd' } },
    ],
    [
      '"Mr. Pike?" then D',
      [
        ['B', 'Questions from the public? Mr. Pike?'],
        ['D', 'Yes, about the culvert.'],
      ],
      claim('D', 'Mr. Pike', null, [0, 'Mr. Pike?']),
      { D: { role: null, name: 'Mr. Pike' } },
    ],
    [
      '"Next is the Town Manager\'s report." then A',
      [
        ['B', "Thank you. Next is the Town Manager's report."],
        ['A', 'The paving bids came in.'],
      ],
      claim('A', null, 'Town Manager', [0, "Town Manager's report."]),
      { A: { role: 'Town Manager', name: null } },
    ],
    [
      '"Thank you, Mr. Pike. Next, Ms. Lee?" then D',
      [
        ['B', 'Thank you, Mr. Pike. Next, Ms. Lee?'],
        ['D', 'Thanks. I live on Elm Street.'],
      ],
      claim('D', 'Ms. Lee', null, [0, 'Ms. Lee?']),
      { D: { role: null, name: 'Ms. Lee' } },
    ],
    [
      'Todd from "Thanks Tom, next item, Todd?"',
      [
        ['B', 'Thanks Tom, next item, Todd?'],
        ['A', 'Sure.'],
      ],
      claim('A', 'Todd', null, [0, 'Todd?']),
      { A: { role: null, name: 'Todd' } },
    ],
    [
      'Todd from "Next item Todd?" after "Main St."',
      [
        ['B', 'Thanks Tom from Main St. Next item Todd?'],
        ['A', 'Sure.'],
      ],
      claim('A', 'Todd', null, [0, 'Next item Todd?']),
      { A: { role: null, name: 'Todd' } },
    ],
    [
      '"Thank you. Next, Mr. Pike?" then D',
      [
        ['C', 'Done.'],
        ['B', 'Thank you. Next, Mr. Pike?'],
        ['D', 'Hi.'],
      ],
      claim('D', 'Mr. Pike', null, [1, 'Mr. Pike?']),
      { D: { role: null, name: 'Mr. Pike' } },
    ],
    [
      '"Next, the assistant town manager." as Assistant Town Manager',
      [
        ['B', 'Next, the assistant town manager.'],
        ['A', 'Thanks.'],
      ],
      claim('A', null, 'Assistant Town Manager', [0, 'the assistant town manager']),
      { A: { role: 'Assistant Town Manager', name: null } },
    ],
    [
      '"Next, Todd." with only the cue in the clause before',
      [
        ['B', 'Thanks. Next, Todd.'],
        ['A', 'I have three items tonight.'],
      ],
      claim('A', 'Todd', null, [0, 'Todd.']),
      { A: { role: null, name: 'Todd' } },
    ],
    [
      '"Over to you, Todd."',
      [
        ['B', 'Over to you, Todd.'],
        ['A', 'I have three items tonight.'],
      ],
      claim('A', 'Todd', null, [0, 'Todd.']),
      { A: { role: null, name: 'Todd' } },
    ],
    [
      '"…we will move on to the clerk\'s report." with lead-in words',
      [
        ['B', "Nothing further? Hearing none, we will move on to the clerk's report."],
        ['A', 'The vital records are up to date.'],
      ],
      claim('A', null, 'Clerk', [0, "the clerk's report."]),
      { A: { role: 'Clerk', name: null } },
    ],
    [
      '"Now let\'s turn to the treasurer\'s report."',
      [
        ['B', "Now let's turn to the treasurer's report."],
        ['A', 'The books are balanced.'],
      ],
      claim('A', null, 'Treasurer', [0, "the treasurer's report"]),
      { A: { role: 'Treasurer', name: null } },
    ],
    [
      'a short roll-call answer followed by the caller',
      [
        ['B', 'Todd?'],
        ['A', 'Here.'],
        ['B', 'Ferris?'],
        ['C', 'Present.'],
      ],
      claim('A', 'Todd', null, [0, 'Todd?']),
      { A: { role: null, name: 'Todd' } },
    ],
    [
      'a three-word answer followed by another speaker',
      [
        ['B', 'Todd?'],
        ['A', 'Yes, I am.'],
        ['C', 'Can I ask something?'],
      ],
      claim('A', 'Todd', null, [0, 'Todd?']),
      { A: { role: null, name: 'Todd' } },
    ],
  ])('keeps %s', (_case, rows, entry, expected) => {
    expect(check(rows, entry)).toEqual(expected);
  });
});

describe('verifySpeakerMap: single-entry support', () => {
  // T4 uses Ferris as a name mid-sentence, so a one-word "Ferris?" is a
  // name. The caller speaks it, so "Present." is not a back-channel.
  const MERGED: [string, string][] = [
    ['B', 'Todd?'],
    ['A', 'Here.'],
    ['B', 'Ferris?'],
    ['A', 'Present.'],
    ['B', 'Thanks to Ferris for the minutes.'],
  ];

  it('drops a label that answers to two different names in a roll call', () => {
    expect(check(MERGED, claim('A', 'Todd', null, [0, 'Todd?'], [2, 'Ferris?']))).toEqual({});
  });

  it('drops a label that answered another name-like call-on the model left out', () => {
    expect(check(MERGED, claim('A', 'Todd', null, [0, 'Todd?']))).toEqual({});
  });

  it('drops a label whose two call-ons give different exact names, even sharing a word', () => {
    const rows: [string, string][] = [
      ['B', 'Todd Barnaby?'],
      ['A', 'Here.'],
      ['B', 'Todd Ferris?'],
      ['A', 'Present.'],
    ];
    expect(
      check(rows, claim('A', 'Todd Barnaby', null, [0, 'Todd Barnaby?'], [2, 'Todd Ferris?'])),
    ).toEqual({});
  });

  it('drops a label whose two call-ons give different exact roles, even sharing a word', () => {
    const rows: [string, string][] = [
      ['B', 'Next, the chair of the board.'],
      ['A', 'Thanks.'],
      ['B', 'Next, board member Ferris?'],
      ['A', 'Sure.'],
    ];
    expect(
      check(
        rows,
        claim(
          'A',
          null,
          'Chair of the Board',
          [0, 'the chair of the board'],
          [2, 'board member Ferris?'],
        ),
      ),
    ).toEqual({});
  });

  it('treats every bare one-word question as a name when the claim rests on one', () => {
    // "Ferris" appears nowhere else, but "Todd?" is just as bare.
    const rows: [string, string][] = [
      ['B', 'Todd?'],
      ['A', 'Here.'],
      ['B', 'Ferris?'],
      ['A', 'Present.'],
    ];
    expect(check(rows, claim('A', 'Todd', null, [0, 'Todd?']))).toEqual({});
  });

  it('drops a label whose full-name claim is not a superset of a name it answered', () => {
    const rows: [string, string][] = [
      ['A', "I'm Todd Pike."],
      ['B', 'Ferris?'],
      ['A', 'Here.'],
      ['B', 'Thanks to Ferris for the minutes.'],
    ];
    expect(check(rows, claim('A', 'Todd Pike', null, [0, "I'm Todd Pike"]))).toEqual({});
  });

  it.each<[string, [string, string][], Entry, Record<string, unknown>]>([
    [
      'a full-name self-introduction and a later first-name call-on',
      [
        ['A', "I'm Todd Pike, the town manager."],
        ['B', 'Questions? Okay, Todd?'],
        ['A', 'Sure.'],
      ],
      claim('A', 'Todd Pike', 'Town Manager', [0, "I'm Todd Pike, the town manager"]),
      { A: { role: 'Town Manager', name: 'Todd Pike' } },
    ],
    [
      '"Mr. Pike?" and "Todd?" both answered, claimed as Todd Pike',
      [
        ['A', "I'm Todd Pike."],
        ['B', 'Mr. Pike?'],
        ['A', 'Here.'],
        ['B', 'Todd?'],
        ['A', 'Yes.'],
      ],
      claim('A', 'Todd Pike', null, [0, "I'm Todd Pike"]),
      { A: { role: null, name: 'Todd Pike' } },
    ],
    [
      'a role self-introduction and answers to "What?" and "Sorry?"',
      [
        ['A', "I'm the town manager."],
        ['B', 'What?'],
        ['A', 'I said yes.'],
        ['B', 'Sorry?'],
        ['A', 'Yes.'],
      ],
      claim('A', null, 'Town Manager', [0, "I'm the town manager"]),
      { A: { role: 'Town Manager', name: null } },
    ],
    [
      'a name call-on and a later answer to "Hello?"',
      [
        ['B', 'Next, Todd?'],
        ['A', 'Thanks.'],
        ['B', 'Hello?'],
        ['A', 'I am here.'],
      ],
      claim('A', 'Todd', null, [0, 'Todd?']),
      { A: { role: null, name: 'Todd' } },
    ],
  ])('keeps %s', (_case, rows, entry, expected) => {
    expect(check(rows, entry)).toEqual(expected);
  });

  it('keeps a name and a role called separately when the claim has both', () => {
    expect(
      verifySpeakerMap(
        out(claim('A', 'Todd', 'Town Manager', [3, 'Todd?'], [7, "Town Manager's report."])),
        MEETING,
      ),
    ).toEqual({ A: { role: 'Town Manager', name: 'Todd' } });
  });

  it('does not pool two entries into one name', () => {
    expect(check(MERGED, claim('A', 'Todd Ferris', null, [0, 'Todd?'], [2, 'Ferris?']))).toEqual(
      {},
    );
    const rows: [string, string][] = [
      ['B', 'Todd?'],
      ['A', 'Here.'],
      ['B', 'Mr. Pike?'],
      ['C', 'Present.'],
      ['A', "I'm told Pike works here."],
    ];
    expect(check(rows, claim('A', 'Todd Pike', null, [0, 'Todd?'], [4, "I'm told Pike"]))).toEqual(
      {},
    );
  });
});

describe('buildTTokenInput with a speaker map', () => {
  it('renders the verified identity in parentheses after the speaker letter', () => {
    const map = verifySpeakerMap(
      out(
        TODD_ROLL_CALL,
        claim('B', 'Marigold Pettibone', 'Chair of the Board', [
          1,
          "I'm Marigold Pettibone, chair of the board",
        ]),
      ),
      MEETING,
    );
    const rendered = buildTTokenInput(MEETING, map).text.split('\n');
    expect(rendered[4]).toBe('[T4] A (Todd): Here.');
    expect(rendered[1]).toBe(
      "[T1] B (Chair of the Board, Marigold Pettibone): I'm Marigold Pettibone, chair of the board.",
    );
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

  it('renders a redacted executive-session line without the identity', () => {
    const utterances = lines([
      ['A', 'I move we enter executive session.'],
      ['A', EXECUTIVE_SESSION_PLACEHOLDER],
    ]);
    const rendered = buildTTokenInput(utterances, {
      A: { role: 'Town Manager', name: 'Todd' },
    }).text.split('\n');
    expect(rendered[0]).toBe('[T0] A (Town Manager, Todd): I move we enter executive session.');
    expect(rendered[1]).toBe(`[T1] A: ${EXECUTIVE_SESSION_PLACEHOLDER}`);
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
    'the quote must start at the beginning of a sentence',
    'a question or a "next"-style call',
    'Thanks and acknowledgments are not call-ons',
    'Thanking or referring to someone is not calling on the next speaker',
    'A label that answers to two different names gets null for both role and name.',
    'Reading a letter or quoting someone aloud is not a self-introduction.',
    'A one- or two-word reply such as "Yeah." followed by someone else is not an answer.',
  ])('contains %j', (phrase) => {
    expect(SPEAKER_MAP_SYSTEM_PROMPT).toContain(phrase);
  });
});
