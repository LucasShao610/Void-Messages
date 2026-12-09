// Profanity filter for Void Messages.
//
// - "mask" words are blanked out ("f***") and the message still goes out.
// - "block" words (hateful slurs) stop the message entirely.
//
// Each word is matched after undoing common disguises: capitals, accents,
// look-alike letters (Cyrillic "а"), leetspeak (sh1t, $hit, @ss), stretched
// letters (fuuuck), punctuation inside a word (f.u.c.k) and spaced-out
// letters (f u c k).
//
// Matching modes:
// - "any":  caught anywhere inside a word (motherfucker, bullshit).
// - "word": caught only as a whole word, optionally with a common prefix or
//           ending (dumbass, dicks, asshole), so "class", "cocktail",
//           "Dickens" and "raccoon" are left alone.
//
// To change the list, edit WORDS below. Write each word in plain lowercase;
// doubled letters must stay doubled in messages ("ass" won't catch "as").

const WORDS = [
  // Swearing: masked.
  ["fuck", "any", "mask"],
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

// Innocent words that would otherwise be caught.
const ALLOWED = new Set([
  "shiitake", "shitake", "scunthorpe", "cocky", "niggard", "niggardly",
  "spicy", "spice", "spices", "spiced", "pricked", "pricking",
]);

const PREFIXES = "(?:dumb|jack|smart|fat|lard|bad|horse|bull)?";
const SUFFIXES = "(?:s|es|ed|d|ing|in|er|ers|y|ie|ies|ty|ties|head|heads|hole|holes|face|wad|bag|hat)?";

// Look-alike characters -> the letter they imitate.
const LOOKALIKES = {
  "0": "o", "1": "i", "!": "i", "|": "i", "3": "e", "4": "a", "@": "a",
  "5": "s", "$": "s", "7": "t", "+": "t", "8": "b", "6": "g", "9": "g",
  // Cyrillic and Greek letters that look Latin
  "а": "a", "е": "e", "о": "o", "р": "p", "с": "c", "у": "y", "х": "x",
  "і": "i", "к": "k", "н": "h", "т": "t", "в": "b", "м": "m",
  "α": "a", "ο": "o", "ε": "e", "ι": "i", "κ": "k", "ν": "v", "τ": "t",
};

// "fuck" -> f+u+c+k+  and  "ass" -> a+s{2,}, so stretched letters still
// match but a doubled letter can't shrink to one ("ass" vs "as").
function pattern(word) {
  return word.replace(/(.)\1*/g, (run, ch) => (run.length > 1 ? `${ch}{2,}` : `${ch}+`));
}

const RULES = WORDS.map(([word, mode, action]) => ({
  word,
  action,
  re: mode === "any"
    ? new RegExp(pattern(word))
    : new RegExp(`^${PREFIXES}${pattern(word)}${SUFFIXES}$`),
}));

// Reduce a chunk of text to bare lowercase letters, undoing disguises.
function normalize(token) {
  return Array.from(
    token.toLowerCase().normalize("NFKD").replace(/\p{M}/gu, "")
  )
    .map((ch) => LOOKALIKES[ch] || ch)
    .join("")
    .replace(/[^a-z]/g, "");
}

// Returns "block", "mask" or null for one normalized chunk.
function judge(letters) {
  if (!letters || ALLOWED.has(letters)) return null;
  let result = null;
  for (const rule of RULES) {
    if (rule.re.test(letters)) {
      if (rule.action === "block") return "block";
      result = "mask";
    }
  }
  return result;
}

// Keep the first character, star out the letters and look-alikes after it.
function maskToken(token) {
  return Array.from(token)
    .map((ch, i) => (i > 0 && /[\p{L}\p{N}@$!|+]/u.test(ch) ? "*" : ch))
    .join("");
}

// text: an already-cleaned message (single spaces between words).
// Returns { blocked: true } or { blocked: false, text }.
function filterMessage(text) {
  const tokens = text.split(" ");
  const letters = tokens.map(normalize);
  const masked = new Array(tokens.length).fill(false);

  for (let i = 0; i < tokens.length; i++) {
    const verdict = judge(letters[i]);
    if (verdict === "block") return { blocked: true };
    if (verdict === "mask") masked[i] = true;
  }

  // Spaced-out words: "f u c k" or "s h 1 t".
  for (let i = 0; i < tokens.length; ) {
    let j = i;
    while (j < tokens.length && letters[j].length === 1) j++;
    if (j - i >= 3) {
      const verdict = judge(letters.slice(i, j).join(""));
      if (verdict === "block") return { blocked: true };
      if (verdict === "mask") for (let k = i; k < j; k++) masked[k] = true;
    }
    i = Math.max(j, i + 1);
  }

  return {
    blocked: false,
    text: tokens.map((t, i) => (masked[i] ? (t.length === 1 ? "*" : maskToken(t)) : t)).join(" "),
  };
}

module.exports = { filterMessage };
