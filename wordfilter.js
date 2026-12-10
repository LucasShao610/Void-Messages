// Profanity filter for Void Messages.
//
// - "mask" words are blanked out ("f***") and the message still goes out.
// - "block" words (hateful slurs) stop the message entirely.
//
// Each word is matched after undoing common disguises: capitals, accents,
// fancy letters (ⓕ, 🅵, ｆ), look-alike letters (Cyrillic "а"), leetspeak
// (sh1t, $hit, @ss), stretched letters (fuuuck), punctuation inside a word
// (f.u.c.k), a "*" standing in for a vowel (f*ck), spaced-out letters
// (f u c k) and words split in two (fu ck, n igger).
//
// Matching modes:
// - "any":  caught anywhere inside a word (motherfucker, bullshit).
// - "word": caught only as a whole word, optionally with a common prefix or
//           ending (dumbass, dicks, asshole), so "class", "cocktail",
//           "Dickens" and "raccoon" are left alone.
//
// No filter catches everything: someone determined will always find a new
// spelling. This one aims to stop the easy tricks without spoiling ordinary
// messages.
//
// To change the list, edit WORDS below. Write each word in plain lowercase;
// doubled letters must stay doubled in messages ("ass" won't catch "as").

const WORDS = [
  // Swearing: masked.
  ["fuck", "any", "mask"],
  ["fvck", "any", "mask"],
  ["phuck", "any", "mask"],
  ["fuk", "word", "mask"],   // "word", so "Fukushima" is left alone
  ["shit", "any", "mask"],
  ["bitch", "any", "mask"],
  ["cunt", "any", "mask"],
  ["whore", "any", "mask"],
  ["slut", "any", "mask"],
  ["twat", "any", "mask"],
  ["bastard", "word", "mask"],
  ["ass", "word", "mask"],
  ["arse", "word", "mask"],
  ["dick", "word", "mask"],
  ["cock", "word", "mask"],
  ["prick", "word", "mask"],
  ["piss", "word", "mask"],
  ["pussy", "word", "mask"],
  ["tit", "word", "mask"],
  ["wank", "word", "mask"],
  ["bollocks", "word", "mask"],
  ["douche", "word", "mask"],

  // Slurs with an innocent second meaning: masked, not blocked,
  // so "a chink in the armour" still gets through.
  ["fag", "word", "mask"],
  ["chink", "word", "mask"],
  ["coon", "word", "mask"],
  ["dyke", "word", "mask"],
  ["spic", "word", "mask"],
  ["gook", "word", "mask"],
  ["beaner", "word", "mask"],

  // Hateful slurs: the whole message is refused.
  ["nigger", "any", "block"],
  ["nigga", "any", "block"],
  ["faggot", "any", "block"],
  ["kike", "word", "block"],
  ["wetback", "any", "block"],
  ["raghead", "any", "block"],
  ["towelhead", "any", "block"],
  ["tranny", "word", "block"],
  ["retard", "word", "block"],
];

// Innocent words that would otherwise be caught. A plural or possessive
// ("shiitakes", "Scunthorpe's") counts too, so only the base form is needed.
const ALLOWED = new Set([
  "shiitake", "shitake", "scunthorpe", "mishit",
  "cocky", "cocker", "cocking", "cocked",
  "niggard", "niggardly", "niggardliness",
  "snigger", "sniggered", "sniggering",
  "spicy", "spice", "spiced", "spicing",
  "pricked", "pricking", "fagin",
  "retarding", "retardant", "retardation",
]);

// Words that are also two everyday words side by side ("my wet back",
// "go ok"), so they're not looked for across a space. Written as one word,
// they still are.
const NO_JOIN = new Set(["wetback", "gook", "coon"]);

// Starts and endings a "word"-mode word may have and still be caught,
// e.g. "dumb" + ass, dick + "head", bitch + "y". The "?" makes each optional.
const PREFIXES = "(?:dumb|jack|smart|fat|lard|bad|horse|bull)?";
const SUFFIXES =
  "(?:s|es|ed|d|ing|in|er|ers|y|ie|ies|ty|ties|head|heads|hole|holes|face|wad|bag|hat|sucker|suckers)?";

// Look-alike letters from other alphabets -> the Latin letter they imitate.
// These are always swapped.
const LETTER_LOOKALIKES = {
  // Cyrillic
  "а": "a", "е": "e", "о": "o", "р": "p", "с": "c", "у": "y", "х": "x",
  "і": "i", "к": "k", "н": "h", "т": "t", "в": "b", "м": "m", "ѕ": "s",
  "ј": "j", "ԁ": "d", "һ": "h", "ӏ": "l", "ԛ": "q", "ԝ": "w", "ү": "y",
  "ɡ": "g",
  // Greek
  "α": "a", "ο": "o", "ε": "e", "ι": "i", "κ": "k", "ν": "v", "τ": "t",
};

// Digits and symbols used as letters (leetspeak). These are only swapped
// inside a word that has at least one real letter, so "sh1t" reads as "shit"
// but "Room 455" and "717" stay numbers.
const SYMBOL_LOOKALIKES = {
  "0": "o", "1": "i", "!": "i", "|": "i", "3": "e", "4": "a", "@": "a",
  "5": "s", "$": "s", "7": "t", "+": "t", "8": "b", "6": "g", "9": "g",
};

// Emoji-style letters (🅵, 🅐, 🇫) aren't turned into plain letters by
// Unicode's own rules, so they're converted by their position in the
// alphabet. Each entry is [code of the "A" in that set, ...].
const FANCY_ALPHABETS = [0x1f150, 0x1f170, 0x1f1e6]; // 🅐-🅩, 🅰-🆉, 🇦-🇿

// Turns a word into a search pattern (a "regular expression").
// "+" means "one or more" and "{2,}" means "two or more", so:
//   "fuck" -> f+u+c+k+   catches "fuuuck" too
//   "ass"  -> a+s{2,}    catches "asss" but not "as"
function pattern(word) {
  return word.replace(/(.)\1*/g, (run, ch) => (run.length > 1 ? `${ch}{2,}` : `${ch}+`));
}

// Build the search patterns for every word once, when the server starts.
// - re:    used on single words. "any" words may appear anywhere inside a
//          word; "word" words must fill the whole word ("^" = start,
//          "$" = end), apart from the allowed starts and endings.
// - whole: every word as a whole word. Used on words joined across a space,
//          so "fu ck" is caught but "this hit" ("thishit") isn't.
// - loose: every word anywhere. Used on spaced-out letters, where there's
//          no telling where one word ends ("y o u a s s").
const RULES = WORDS.map(([word, mode, action]) => {
  const whole = new RegExp(`^${PREFIXES}${pattern(word)}${SUFFIXES}$`);
  return {
    word,
    action,
    re: mode === "any" ? new RegExp(pattern(word)) : whole,
    whole,
    loose: new RegExp(pattern(word), "g"),
  };
});

// Reduce a chunk of text to bare lowercase letters, undoing disguises:
//   "F.Ü.C.K"  -> split accents off letters and drop them -> "F.U.C.K"
//              -> lowercase -> "f.u.c.k"
//              -> keep only a-z -> "fuck"
//   "$h1t"     -> it has real letters, so swap leetspeak -> "shit"
function normalize(token) {
  let s = Array.from(token.normalize("NFKD").replace(/\p{M}/gu, ""))
    .map((ch) => {
      const code = ch.codePointAt(0);
      for (const a of FANCY_ALPHABETS) {
        if (code >= a && code < a + 26) return String.fromCharCode(97 + code - a);
      }
      return ch;
    })
    .join("")
    .toLowerCase();
  s = Array.from(s).map((ch) => LETTER_LOOKALIKES[ch] || ch).join("");
  if (/[a-z]/.test(s)) s = Array.from(s).map((ch) => SYMBOL_LOOKALIKES[ch] || ch).join("");
  return s.replace(/[^a-z]/g, "");
}

// Is this (normalized) word on the allowed list, as is or with a final "s"?
function isAllowed(letters) {
  return ALLOWED.has(letters) || (letters.endsWith("s") && ALLOWED.has(letters.slice(0, -1)));
}

// Every reading of one word worth checking. A word like "ass!" is checked
// both with its edge symbols read as letters ("assi") and with them dropped
// ("ass"), since "!" is a disguised "i" in "sh!t" but just punctuation at
// the end of a sentence. Hyphenated words are also checked part by part
// ("ass-kicker"), and each "*" is tried as every vowel ("f*ck").
function readings(token) {
  const out = [token, token.replace(/^[^\p{L}]+|[^\p{L}]+$/gu, "")];
  if (/[-/]/.test(token)) out.push(...token.split(/[-/]+/));
  const stars = (token.match(/\*/g) || []).length;
  if (stars >= 1 && stars <= 2) {
    let variants = [token];
    for (let n = 0; n < stars; n++) {
      variants = variants.flatMap((v) => [..."aeiou"].map((vowel) => v.replace("*", vowel)));
    }
    out.push(...variants);
  }
  return out.map(normalize);
}

// The worse of two verdicts: "block" beats "mask" beats null (fine).
function worse(a, b) {
  return a === "block" || b === "block" ? "block" : a || b;
}

// Checks one word in every reading. Returns "block", "mask" or null.
function judgeToken(token) {
  const all = readings(token);
  // The first two readings are the whole word; if that's allowed, so is it.
  if (isAllowed(all[0]) || isAllowed(all[1])) return null;
  let result = null;
  for (const letters of all) {
    if (!letters || isAllowed(letters)) continue;
    for (const rule of RULES) {
      if (rule.re.test(letters)) result = worse(result, rule.action);
    }
  }
  return result;
}

// Checks words joined across spaces: they must make a whole listed word.
function judgeJoined(letters) {
  if (letters.length < 4 || isAllowed(letters)) return null;
  let result = null;
  for (const rule of RULES) {
    if (!NO_JOIN.has(rule.word) && rule.whole.test(letters)) result = worse(result, rule.action);
  }
  return result;
}

// Keep the first character and star out the rest, apart from ordinary
// punctuation: "sh1t," -> "s***,". Symbols are starred too, since they may be
// standing in for letters ("$", "@", "ⓕ").
function maskToken(token) {
  return Array.from(token)
    .map((ch, i) => (i > 0 && !/[.,?;:'"()[\]{}-]/.test(ch) ? "*" : ch))
    .join("");
}

// text: an already-cleaned message (single spaces between words).
// Returns { blocked: true } or { blocked: false, text }.
function filterMessage(text) {
  const tokens = text.split(" ");
  const masked = new Array(tokens.length).fill(false); // which words to star out

  // 1. Check each word on its own.
  for (let i = 0; i < tokens.length; i++) {
    const verdict = judgeToken(tokens[i]);
    if (verdict === "block") return { blocked: true };
    if (verdict === "mask") masked[i] = true;
  }

  // The rest looks across spaces. Words that are only punctuation ("-", "...")
  // are skipped, so "f - u - c - k" reads the same as "f u c k".
  const core = tokens.map((t) => normalize(t.replace(/^[^\p{L}]+|[^\p{L}]+$/gu, "")) || normalize(t));
  const real = [];
  for (let i = 0; i < tokens.length; i++) if (core[i]) real.push(i);

  // 2. A word split in two or three: "fu ck", "n igger", "nig ger".
  for (let a = 0; a < real.length; a++) {
    let joined = core[real[a]];
    for (let b = a + 1; b < real.length && b <= a + 2; b++) {
      joined += core[real[b]];
      const verdict = judgeJoined(joined);
      if (verdict === "block") return { blocked: true };
      if (verdict === "mask") for (let k = a; k <= b; k++) masked[real[k]] = true;
    }
  }

  // 3. Spaced-out letters: "f u c k" or "y o u a s s". Find each run of 3 or
  // more one-letter words in a row, join them up, and star out any listed
  // word found inside.
  for (let a = 0; a < real.length; ) {
    let b = a;
    while (b < real.length && core[real[b]].length === 1) b++;
    if (b - a >= 3) {
      const run = real.slice(a, b);
      const letters = run.map((i) => core[i]).join("");
      if (!isAllowed(letters)) {
        for (const rule of RULES) {
          rule.loose.lastIndex = 0;
          let m;
          while ((m = rule.loose.exec(letters))) {
            if (rule.action === "block") return { blocked: true };
            for (let k = m.index; k < m.index + m[0].length; k++) masked[run[k]] = true;
          }
        }
      }
    }
    a = Math.max(b, a + 1);
  }

  // Put the message back together with the caught words starred out.
  return {
    blocked: false,
    text: tokens.map((t, i) => (masked[i] ? (t.length === 1 ? "*" : maskToken(t)) : t)).join(" "),
  };
}

module.exports = { filterMessage };
