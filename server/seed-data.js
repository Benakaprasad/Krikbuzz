export const MATCHES_SEED = [
  {
    id: 'demo',
    title: 'Mumbai Mavericks vs Bengaluru Strikers',
    shortTitle: 'MUM vs BLR',
    series: 'India AI Premier Cup · Live Simulator',
    venue: 'Wankhede Stadium, Mumbai',
    format: 'T10 Express',
    mode: 'simulator',
    maxOvers: 10,
    wicketsLimit: 10,
    toss: 'Mumbai Mavericks won the toss and elected to bat',
    status: 'live',
    teamA: {
      code: 'MUM',
      name: 'Mumbai Mavericks',
      color: '#2563EB',
      accent: '#60A5FA',
      batters: [
        'Arjun Mehta',
        'Rohan Kulkarni',
        'Kabir Verma',
        'Devansh Joshi',
        'Siddharth Rao',
        'Pranav Nair',
        'Tanmay Deshmukh',
        'Harshvardhan Patel',
        'Nikhil Sawant',
        'Raghav Shetty',
        'Vikramaditya Singh',
      ],
      bowlers: [
        { name: 'Vikramaditya Singh', style: 'Right-arm fast' },
        { name: 'Nikhil Sawant', style: 'Left-arm medium-fast' },
        { name: 'Raghav Shetty', style: 'Leg-break googly' },
        { name: 'Tanmay Deshmukh', style: 'Right-arm off-spin' },
        { name: 'Harshvardhan Patel', style: 'Right-arm fast-medium' },
      ],
    },
    teamB: {
      code: 'BLR',
      name: 'Bengaluru Strikers',
      color: '#DC2626',
      accent: '#F87171',
      batters: [
        'Karthik Gowda',
        'Aryan Reddy',
        'Dhruv Bhatia',
        'Ishaan Menon',
        'Varun Iyer',
        'Shreyas Hegde',
        'Kunal Malhotra',
        'Adithya Shenoy',
        'Mayank Tiwari',
        'Rishabh Bansal',
        'Saurabh Chawla',
      ],
      bowlers: [
        { name: 'Saurabh Chawla', style: 'Right-arm express' },
        { name: 'Rishabh Bansal', style: 'Left-arm orthodox' },
        { name: 'Mayank Tiwari', style: 'Right-arm medium' },
        { name: 'Adithya Shenoy', style: 'Right-arm wrist-spin' },
        { name: 'Kunal Malhotra', style: 'Right-arm fast-medium' },
      ],
    },
  },
  {
    id: 'classic-chase',
    title: 'India Classic XI vs Australia Classic XI',
    shortTitle: 'IND vs AUS',
    series: 'Classic 5-Over Thriller · Ball-by-Ball Replay',
    venue: 'Melbourne Cricket Ground (MCG)',
    format: 'T5 Replay',
    mode: 'replay',
    maxOvers: 5,
    wicketsLimit: 10,
    toss: 'India Classic XI won the toss and elected to bat first',
    status: 'live',
    teamA: {
      code: 'IND',
      name: 'India Classic XI',
      color: '#1D4ED8',
      accent: '#60A5FA',
      batters: ['R. Sharma', 'V. Kohli', 'S. Yadav', 'H. Pandya', 'R. Jadeja', 'R. Pant'],
      bowlers: [
        { name: 'J. Bumrah', style: 'Right-arm express yorkers' },
        { name: 'A. Singh', style: 'Left-arm swing' },
        { name: 'K. Yadav', style: 'Left-arm wrist spin' },
        { name: 'H. Pandya', style: 'Right-arm seam' },
      ],
    },
    teamB: {
      code: 'AUS',
      name: 'Australia Classic XI',
      color: '#CA8A04',
      accent: '#FACC15',
      batters: ['T. Head', 'M. Marsh', 'G. Maxwell', 'M. Stoinis', 'T. David', 'P. Cummins'],
      bowlers: [
        { name: 'M. Stark', style: 'Left-arm express' },
        { name: 'P. Cummins', style: 'Right-arm fast' },
        { name: 'A. Zampa', style: 'Leg-break googly' },
        { name: 'J. Hazlewood', style: 'Right-arm accuracy' },
      ],
    },
  },
];

export const SHOT_DESCRIPTIONS = {
  0: ['solid forward defense', 'beaten outside off', 'mistimed back to bowler', 'crisp punch straight to cover', 'tight leave outside off'],
  1: ['worked into mid-wicket gap', 'tapped to third man', 'glanced fine to leg', 'punched down to long-on', 'quick single to point'],
  2: ['driven through extra cover', 'whipped nicely to deep square', 'placed into the deep pocket', 'pushed past mid-off for a brace'],
  3: ['timed sweetly into the outfield gap', 'superb running turns two into three', 'cut hard past backward point'],
  4: ['cracking cover drive', 'scorching pull through mid-wicket', 'classic straight drive', 'razor-sharp late cut', 'lofted cleanly over mid-off'],
  6: ['launched towering over long-on', 'massive slog sweep into the stands', 'effortless pick-up over deep square', 'monstrous hit straight down the ground', 'clean strike over extra cover'],
};

export const DISMISSAL_TYPES = [
  { kind: 'caught', text: (batter, bowler, fielder) => `${batter} c ${fielder} b ${bowler}` },
  { kind: 'bowled', text: (batter, bowler) => `${batter} b ${bowler}` },
  { kind: 'lbw', text: (batter, bowler) => `${batter} lbw b ${bowler}` },
  { kind: 'caught', text: (batter, bowler) => `${batter} c & b ${bowler}` },
  { kind: 'stumped', text: (batter, bowler, fielder) => `${batter} st ${fielder} b ${bowler}` },
  { kind: 'run out', text: (batter, _bowler, fielder) => `${batter} run out (${fielder})` },
];

export const SEEDED_CHAT_MESSAGES = [
  { name: 'Priya N.', text: 'What a pitch at Wankhede tonight! Expecting fireworks in the powerplay.' },
  { name: 'Vikram K.', text: 'Locking in 6-10 for the opening over, smart money says cautious start.' },
];

export const CLASSIC_CHAT_MESSAGES = [
  { name: 'Ananya S.', text: 'That Bumrah final over against Stoinis & David never gets old!' },
  { name: 'Karthik R.', text: 'Watch out for the Free Hit six in Over 2 of the chase — pure drama.' },
];
