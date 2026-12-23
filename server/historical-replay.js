/**
 * Curated ball-by-ball Classic T20 5-Over Chase Replay (`classic-chase`).
 * Clearly labeled as a historical-style scripted replay (not claiming to be a live TV feed).
 * Features authentic momentum swings:
 *   - Innings 1 (IND): 58/3 in 5.0 overs (early wicket, power hitting, death-over squeeze)
 *   - Innings 2 (AUS): thrilling chase with a No-Ball FREE HIT six, middle collapse, and last-ball finish!
 * Every delivery is strictly structured so the scoreboard, charts, predictions, and AI Q&A
 * derive 100% consistent stats from the stored ball log.
 */

export const CLASSIC_REPLAY_BALLS = [
  // ======================== INNINGS 1 — IND (5 overs) ========================
  // Over 1 — Mitchell Stark (10 runs)
  { innings: 1, over: 1, ballInOver: 1, isLegal: true, runs: 0, extraRuns: 0, extraType: null, isWicket: false, batter: 'R. Sharma', nonStriker: 'V. Kohli', bowler: 'M. Stark', shot: 'steep bounce outside off, carefully watched' },
  { innings: 1, over: 1, ballInOver: 2, isLegal: true, runs: 4, extraRuns: 0, extraType: null, isWicket: false, batter: 'R. Sharma', nonStriker: 'V. Kohli', bowler: 'M. Stark', shot: 'signature pull behind square leg for four' },
  { innings: 1, over: 1, ballInOver: 3, isLegal: true, runs: 1, extraRuns: 0, extraType: null, isWicket: false, batter: 'R. Sharma', nonStriker: 'V. Kohli', bowler: 'M. Stark', shot: 'tucked softly to mid-wicket for a quick single' },
  { innings: 1, over: 1, ballInOver: 4, isLegal: true, runs: 0, extraRuns: 0, extraType: null, isWicket: false, batter: 'V. Kohli', nonStriker: 'R. Sharma', bowler: 'M. Stark', shot: 'crisp defensive stride, straight to cover' },
  { innings: 1, over: 1, ballInOver: 5, isLegal: true, runs: 4, extraRuns: 0, extraType: null, isWicket: false, batter: 'V. Kohli', nonStriker: 'R. Sharma', bowler: 'M. Stark', shot: 'vintage cover drive racing past extra cover' },
  { innings: 1, over: 1, ballInOver: 6, isLegal: true, runs: 1, extraRuns: 0, extraType: null, isWicket: false, batter: 'V. Kohli', nonStriker: 'R. Sharma', bowler: 'M. Stark', shot: 'punched down to long-on to keep strike' },

  // Over 2 — Pat Cummins (9 runs, 1 wicket)
  { innings: 1, over: 2, ballInOver: 1, isLegal: true, runs: 2, extraRuns: 0, extraType: null, isWicket: false, batter: 'V. Kohli', nonStriker: 'R. Sharma', bowler: 'P. Cummins', shot: 'flicked into deep square gap, hard running for two' },
  { innings: 1, over: 2, ballInOver: 2, isLegal: true, runs: 0, extraRuns: 0, extraType: null, isWicket: true, dismissalKind: 'caught', dismissedBatter: 'V. Kohli', dismissal: 'V. Kohli c G. Maxwell b P. Cummins', batter: 'V. Kohli', nonStriker: 'R. Sharma', bowler: 'P. Cummins', shot: 'top-edged hook held brilliantly at fine leg' },
  { innings: 1, over: 2, ballInOver: 3, isLegal: true, runs: 1, extraRuns: 0, extraType: null, isWicket: false, batter: 'S. Yadav', nonStriker: 'R. Sharma', bowler: 'P. Cummins', shot: 'steered gently down to third man to get off the mark' },
  { innings: 1, over: 2, ballInOver: 4, isLegal: false, runs: 0, extraRuns: 1, extraType: 'wide', isWicket: false, batter: 'R. Sharma', nonStriker: 'S. Yadav', bowler: 'P. Cummins', shot: 'bouncer strays wide down leg side' },
  { innings: 1, over: 2, ballInOver: 4, isLegal: true, runs: 4, extraRuns: 0, extraType: null, isWicket: false, batter: 'R. Sharma', nonStriker: 'S. Yadav', bowler: 'P. Cummins', shot: 'flicked over backward square leg to the rope' },
  { innings: 1, over: 2, ballInOver: 5, isLegal: true, runs: 0, extraRuns: 0, extraType: null, isWicket: false, batter: 'R. Sharma', nonStriker: 'S. Yadav', bowler: 'P. Cummins', shot: 'hard length hits high on the bat, dot ball' },
  { innings: 1, over: 2, ballInOver: 6, isLegal: true, runs: 1, extraRuns: 0, extraType: null, isWicket: false, batter: 'R. Sharma', nonStriker: 'S. Yadav', bowler: 'P. Cummins', shot: 'dabbed into point for a sharp single' },

  // Over 3 — Adam Zampa (14 runs)
  { innings: 1, over: 3, ballInOver: 1, isLegal: true, runs: 6, extraRuns: 0, extraType: null, isWicket: false, batter: 'R. Sharma', nonStriker: 'S. Yadav', bowler: 'A. Zampa', shot: 'danced down and launched straight over the sightscreen' },
  { innings: 1, over: 3, ballInOver: 2, isLegal: true, runs: 1, extraRuns: 0, extraType: null, isWicket: false, batter: 'R. Sharma', nonStriker: 'S. Yadav', bowler: 'A. Zampa', shot: 'milked calmly to long-off' },
  { innings: 1, over: 3, ballInOver: 3, isLegal: true, runs: 4, extraRuns: 0, extraType: null, isWicket: false, batter: 'S. Yadav', nonStriker: 'R. Sharma', bowler: 'A. Zampa', shot: 'trademark inside-out scoop over short fine' },
  { innings: 1, over: 3, ballInOver: 4, isLegal: true, runs: 0, extraRuns: 0, extraType: null, isWicket: false, batter: 'S. Yadav', nonStriker: 'R. Sharma', bowler: 'A. Zampa', shot: 'clever googly defended back to the bowler' },
  { innings: 1, over: 3, ballInOver: 5, isLegal: true, runs: 2, extraRuns: 0, extraType: null, isWicket: false, batter: 'S. Yadav', nonStriker: 'R. Sharma', bowler: 'A. Zampa', shot: 'swept fine into the deep square pocket' },
  { innings: 1, over: 3, ballInOver: 6, isLegal: true, runs: 1, extraRuns: 0, extraType: null, isWicket: false, batter: 'S. Yadav', nonStriker: 'R. Sharma', bowler: 'A. Zampa', shot: 'punched through covers to retain strike' },

  // Over 4 — Josh Hazlewood (11 runs, 1 wicket)
  { innings: 1, over: 4, ballInOver: 1, isLegal: true, runs: 6, extraRuns: 0, extraType: null, isWicket: false, batter: 'S. Yadav', nonStriker: 'R. Sharma', bowler: 'J. Hazlewood', shot: 'whipped effortlessly over deep backward square for six' },
  { innings: 1, over: 4, ballInOver: 2, isLegal: true, runs: 0, extraRuns: 0, extraType: null, isWicket: true, dismissalKind: 'bowled', dismissedBatter: 'S. Yadav', dismissal: 'S. Yadav b J. Hazlewood', batter: 'S. Yadav', nonStriker: 'R. Sharma', bowler: 'J. Hazlewood', shot: 'pinpoint yorker sneaks underneath and rattles leg stump' },
  { innings: 1, over: 4, ballInOver: 3, isLegal: true, runs: 0, extraRuns: 0, extraType: null, isWicket: false, batter: 'H. Pandya', nonStriker: 'R. Sharma', bowler: 'J. Hazlewood', shot: 'heavy hard-length delivery beats the outside edge' },
  { innings: 1, over: 4, ballInOver: 4, isLegal: true, runs: 4, extraRuns: 0, extraType: null, isWicket: false, batter: 'H. Pandya', nonStriker: 'R. Sharma', bowler: 'J. Hazlewood', shot: 'muscled flat past mid-off for a blistering four' },
  { innings: 1, over: 4, ballInOver: 5, isLegal: true, runs: 0, extraRuns: 0, extraType: null, isWicket: false, batter: 'H. Pandya', nonStriker: 'R. Sharma', bowler: 'J. Hazlewood', shot: 'dug out back down the pitch, smart bowling' },
  { innings: 1, over: 4, ballInOver: 6, isLegal: true, runs: 1, extraRuns: 0, extraType: null, isWicket: false, batter: 'H. Pandya', nonStriker: 'R. Sharma', bowler: 'J. Hazlewood', shot: 'tapped into the off-side gap' },

  // Over 5 — Mitchell Stark (14 runs, 1 wicket -> Total: 58/3 in 5.0 ov, Target 59)
  { innings: 1, over: 5, ballInOver: 1, isLegal: true, runs: 6, extraRuns: 0, extraType: null, isWicket: false, batter: 'H. Pandya', nonStriker: 'R. Sharma', bowler: 'M. Stark', shot: 'clean pick-up launched high into the second tier' },
  { innings: 1, over: 5, ballInOver: 2, isLegal: true, runs: 1, extraRuns: 0, extraType: null, isWicket: false, batter: 'H. Pandya', nonStriker: 'R. Sharma', bowler: 'M. Stark', shot: 'yorker squeezed out to deep cover' },
  { innings: 1, over: 5, ballInOver: 3, isLegal: true, runs: 4, extraRuns: 0, extraType: null, isWicket: false, batter: 'R. Sharma', nonStriker: 'H. Pandya', bowler: 'M. Stark', shot: 'blazing straight drive past the stumps' },
  { innings: 1, over: 5, ballInOver: 4, isLegal: true, runs: 0, extraRuns: 0, extraType: null, isWicket: true, dismissalKind: 'caught', dismissedBatter: 'R. Sharma', dismissal: 'R. Sharma c T. Head b M. Stark', batter: 'R. Sharma', nonStriker: 'H. Pandya', bowler: 'M. Stark', shot: 'slower cutter slices straight to deep mid-off' },
  { innings: 1, over: 5, ballInOver: 5, isLegal: true, runs: 1, extraRuns: 0, extraType: null, isWicket: false, batter: 'R. Jadeja', nonStriker: 'H. Pandya', bowler: 'M. Stark', shot: 'glanced neatly behind square' },
  { innings: 1, over: 5, ballInOver: 6, isLegal: true, runs: 2, extraRuns: 0, extraType: null, isWicket: false, batter: 'H. Pandya', nonStriker: 'R. Jadeja', bowler: 'M. Stark', shot: 'punched hard into deep mid-wicket, two to finish' },

  // ======================== INNINGS 2 — AUS (Target: 59) ========================
  // Over 1 — Jasprit Bumrah (8 runs)
  { innings: 2, over: 1, ballInOver: 1, isLegal: true, runs: 0, extraRuns: 0, extraType: null, isWicket: false, batter: 'T. Head', nonStriker: 'M. Marsh', bowler: 'J. Bumrah', shot: 'laser-guided outswinger whizzes past the bat' },
  { innings: 2, over: 1, ballInOver: 2, isLegal: true, runs: 4, extraRuns: 0, extraType: null, isWicket: false, batter: 'T. Head', nonStriker: 'M. Marsh', bowler: 'J. Bumrah', shot: 'cracked firmly through backward point' },
  { innings: 2, over: 1, ballInOver: 3, isLegal: true, runs: 1, extraRuns: 0, extraType: null, isWicket: false, batter: 'T. Head', nonStriker: 'M. Marsh', bowler: 'J. Bumrah', shot: 'dropped softly at mid-on for one' },
  { innings: 2, over: 1, ballInOver: 4, isLegal: true, runs: 2, extraRuns: 0, extraType: null, isWicket: false, batter: 'M. Marsh', nonStriker: 'T. Head', bowler: 'J. Bumrah', shot: 'pushed elegantly into the cover gap' },
  { innings: 2, over: 1, ballInOver: 5, isLegal: true, runs: 0, extraRuns: 0, extraType: null, isWicket: false, batter: 'M. Marsh', nonStriker: 'T. Head', bowler: 'J. Bumrah', shot: 'speared yorker defended right under the eyes' },
  { innings: 2, over: 1, ballInOver: 6, isLegal: true, runs: 1, extraRuns: 0, extraType: null, isWicket: false, batter: 'M. Marsh', nonStriker: 'T. Head', bowler: 'J. Bumrah', shot: 'worked to fine leg to close the opening over' },

  // Over 2 — Arshdeep Singh (14 runs incl. No-Ball + FREE HIT SIX!)
  { innings: 2, over: 2, ballInOver: 1, isLegal: true, runs: 1, extraRuns: 0, extraType: null, isWicket: false, batter: 'M. Marsh', nonStriker: 'T. Head', bowler: 'A. Singh', shot: 'nudged toward square leg' },
  { innings: 2, over: 2, ballInOver: 2, isLegal: true, runs: 4, extraRuns: 0, extraType: null, isWicket: false, batter: 'T. Head', nonStriker: 'M. Marsh', bowler: 'A. Singh', shot: 'slashed boldly over backward point' },
  { innings: 2, over: 2, ballInOver: 3, isLegal: false, runs: 0, extraRuns: 1, extraType: 'noball', isWicket: false, batter: 'T. Head', nonStriker: 'M. Marsh', bowler: 'A. Singh', shot: 'overstepped the popping crease — NO-BALL! Free Hit coming up!' },
  { innings: 2, over: 2, ballInOver: 3, isLegal: true, isFreeHit: true, runs: 6, extraRuns: 0, extraType: null, isWicket: false, batter: 'T. Head', nonStriker: 'M. Marsh', bowler: 'A. Singh', shot: 'FREE HIT! Clubbed flat over long-on into the crowd!' },
  { innings: 2, over: 2, ballInOver: 4, isLegal: true, runs: 0, extraRuns: 0, extraType: null, isWicket: false, batter: 'T. Head', nonStriker: 'M. Marsh', bowler: 'A. Singh', shot: 'sharp change of pace, dot ball pulls it back' },
  { innings: 2, over: 2, ballInOver: 5, isLegal: true, runs: 1, extraRuns: 0, extraType: null, isWicket: false, batter: 'T. Head', nonStriker: 'M. Marsh', bowler: 'A. Singh', shot: 'angled off the bat down to deep third' },
  { innings: 2, over: 2, ballInOver: 6, isLegal: true, runs: 1, extraRuns: 0, extraType: null, isWicket: false, batter: 'M. Marsh', nonStriker: 'T. Head', bowler: 'A. Singh', shot: 'pushed past mid-off for a single' },

  // Over 3 — Kuldeep Yadav (8 runs, 2 wickets — HUGE fightback!)
  { innings: 2, over: 3, ballInOver: 1, isLegal: true, runs: 0, extraRuns: 0, extraType: null, isWicket: true, dismissalKind: 'stumped', dismissedBatter: 'M. Marsh', dismissal: 'M. Marsh st R. Pant b K. Yadav', batter: 'M. Marsh', nonStriker: 'T. Head', bowler: 'K. Yadav', shot: 'flighted wrong-un spins past the bat, lightning glovework!' },
  { innings: 2, over: 3, ballInOver: 2, isLegal: true, runs: 4, extraRuns: 0, extraType: null, isWicket: false, batter: 'G. Maxwell', nonStriker: 'T. Head', bowler: 'K. Yadav', shot: 'reverse-swept boldly past backward point' },
  { innings: 2, over: 3, ballInOver: 3, isLegal: true, runs: 0, extraRuns: 0, extraType: null, isWicket: true, dismissalKind: 'lbw', dismissedBatter: 'G. Maxwell', dismissal: 'G. Maxwell lbw b K. Yadav', batter: 'G. Maxwell', nonStriker: 'T. Head', bowler: 'K. Yadav', shot: 'skids straight on, pinned dead in front of middle stump!' },
  { innings: 2, over: 3, ballInOver: 4, isLegal: true, runs: 1, extraRuns: 0, extraType: null, isWicket: false, batter: 'M. Stoinis', nonStriker: 'T. Head', bowler: 'K. Yadav', shot: 'tapped safely to mid-wicket' },
  { innings: 2, over: 3, ballInOver: 5, isLegal: true, runs: 2, extraRuns: 0, extraType: null, isWicket: false, batter: 'T. Head', nonStriker: 'M. Stoinis', bowler: 'K. Yadav', shot: 'cut firmly into deep point for a brace' },
  { innings: 2, over: 3, ballInOver: 6, isLegal: true, runs: 1, extraRuns: 0, extraType: null, isWicket: false, batter: 'T. Head', nonStriker: 'M. Stoinis', bowler: 'K. Yadav', shot: 'single down to long-on' },

  // Over 4 — Hardik Pandya (13 runs, 1 wicket — Tension rises!)
  { innings: 2, over: 4, ballInOver: 1, isLegal: true, runs: 6, extraRuns: 0, extraType: null, isWicket: false, batter: 'T. Head', nonStriker: 'M. Stoinis', bowler: 'H. Pandya', shot: 'pulled with disdain into the mid-wicket stands' },
  { innings: 2, over: 4, ballInOver: 2, isLegal: true, runs: 0, extraRuns: 0, extraType: null, isWicket: true, dismissalKind: 'caught', dismissedBatter: 'T. Head', dismissal: 'T. Head c S. Yadav b H. Pandya', batter: 'T. Head', nonStriker: 'M. Stoinis', bowler: 'H. Pandya', shot: 'huge wicket! Caught at deep cover right on the rope!' },
  { innings: 2, over: 4, ballInOver: 3, isLegal: true, runs: 1, extraRuns: 0, extraType: null, isWicket: false, batter: 'T. David', nonStriker: 'M. Stoinis', bowler: 'H. Pandya', shot: 'driven hard down to long-off' },
  { innings: 2, over: 4, ballInOver: 4, isLegal: true, runs: 4, extraRuns: 0, extraType: null, isWicket: false, batter: 'M. Stoinis', nonStriker: 'T. David', bowler: 'H. Pandya', shot: 'blazed cleanly past extra cover' },
  { innings: 2, over: 4, ballInOver: 5, isLegal: true, runs: 1, extraRuns: 0, extraType: null, isWicket: false, batter: 'M. Stoinis', nonStriker: 'T. David', bowler: 'H. Pandya', shot: 'smart dab behind square' },
  { innings: 2, over: 4, ballInOver: 6, isLegal: true, runs: 1, extraRuns: 0, extraType: null, isWicket: false, batter: 'T. David', nonStriker: 'M. Stoinis', bowler: 'H. Pandya', shot: 'guided to third man — 16 needed off the final over!' },

  // Over 5 — Jasprit Bumrah (Final Over: AUS need 16 off 6 -> 13 runs, IND win by 2 runs!)
  { innings: 2, over: 5, ballInOver: 1, isLegal: true, runs: 4, extraRuns: 0, extraType: null, isWicket: false, batter: 'T. David', nonStriker: 'M. Stoinis', bowler: 'J. Bumrah', shot: 'drilled straight back past Bumrah for four! 12 off 5.' },
  { innings: 2, over: 5, ballInOver: 2, isLegal: true, runs: 1, extraRuns: 0, extraType: null, isWicket: false, batter: 'T. David', nonStriker: 'M. Stoinis', bowler: 'J. Bumrah', shot: 'toe-end to long-on, single only! 11 off 4.' },
  { innings: 2, over: 5, ballInOver: 3, isLegal: true, runs: 6, extraRuns: 0, extraType: null, isWicket: false, batter: 'M. Stoinis', nonStriker: 'T. David', bowler: 'J. Bumrah', shot: 'MONSTROUS six over cow corner! 5 needed off 3!' },
  { innings: 2, over: 5, ballInOver: 4, isLegal: true, runs: 0, extraRuns: 0, extraType: null, isWicket: true, dismissalKind: 'bowled', dismissedBatter: 'M. Stoinis', dismissal: 'M. Stoinis b J. Bumrah', batter: 'M. Stoinis', nonStriker: 'T. David', bowler: 'J. Bumrah', shot: 'UNPLAYABLE toe-crushing yorker shatters the stumps! 5 off 2!' },
  { innings: 2, over: 5, ballInOver: 5, isLegal: true, runs: 1, extraRuns: 0, extraType: null, isWicket: false, batter: 'P. Cummins', nonStriker: 'T. David', bowler: 'J. Bumrah', shot: 'digs out the slower ball to mid-off — 4 needed off the final ball!' },
  { innings: 2, over: 5, ballInOver: 6, isLegal: true, runs: 1, extraRuns: 0, extraType: null, isWicket: false, batter: 'T. David', nonStriker: 'P. Cummins', bowler: 'J. Bumrah', shot: 'blocked hard down to long-on, only ONE — India hold their nerve by 2 runs!' },
];
