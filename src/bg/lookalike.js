// Telling a copy from a token that only shares a ticker, and catching tickers dressed up
// to look like another one ($STARKK, $ST4RK, $STARK with a Cyrillic "А", $STRAK).
//
// Both tickers and names are reduced to a "skeleton": accents dropped, look-alike letters
// from other alphabets and digits mapped to the Latin letter they imitate, everything but
// letters and digits removed, and doubled letters collapsed. Two tickers look alike when
// their skeletons match, or (for 4+ letters) differ by one letter added, removed, changed
// or swapped with its neighbour.

// Cyrillic and Greek capitals that look like Latin ones.
const HOMOGLYPHS = {
  "А": "A", "В": "B", "Е": "E", "К": "K", "М": "M", "Н": "H", "О": "O", "Р": "P", "С": "C", "Т": "T", "Х": "X", "У": "Y",
  "І": "I", "Ј": "J", "Ѕ": "S", "Ԁ": "D", "Ԛ": "Q", "Ԝ": "W",
  "Α": "A", "Β": "B", "Ε": "E", "Ζ": "Z", "Η": "H", "Ι": "I", "Κ": "K", "Μ": "M", "Ν": "N", "Ο": "O", "Ρ": "P", "Τ": "T", "Υ": "Y", "Χ": "X",
};
// Digits and signs used in place of letters.
const STAND_INS = { "0": "O", "1": "I", "3": "E", "4": "A", "5": "S", "7": "T", "8": "B", "|": "I", "!": "I", "@": "A", "$": "S", "L": "I" };

export function skeleton(s) {
  const t = String(s || "").normalize("NFKD").replace(/[̀-ͯ]/g, "").toUpperCase();
  return [...t]
    .map((ch) => HOMOGLYPHS[ch] || STAND_INS[ch] || ch)
    .join("")
    .replace(/[^A-Z0-9]/g, "")
    .replace(/(.)\1+/g, "$1");
}

// Edits between two short strings, counting a swap of neighbours as one (capped at 2).
function distance(a, b) {
  if (Math.abs(a.length - b.length) > 1) return 2;
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  }
  return Math.min(2, d[a.length][b.length]);
}

// Is `other` a ticker dressed up to look like `sym`? (Not the same ticker: that's a match.)
export function tickerLooksLike(other, sym) {
  const a = String(other || "").replace(/^\$/, "").trim().toUpperCase(), b = String(sym || "").replace(/^\$/, "").trim().toUpperCase();
  if (!a || !b || a === b) return false;
  const sa = skeleton(a), sb = skeleton(b);
  if (!sa || !sb) return false;
  if (sa === sb) return true;
  return Math.min(sa.length, sb.length) >= 4 && distance(sa, sb) <= 1;
}

// Same name, ignoring case, spacing, punctuation, look-alike letters and a trailing
// "token" or "coin" as a word of its own ("Dog wif hat" = "dogwifhat"; "Starknet Token" =
// "StarkNet"; but "Pumpcoin" is not "Pump").
const nameKey = (s) => skeleton(String(s || "").replace(/[\s_-]+(token|coin)\s*$/i, ""));
export function sameName(a, b) {
  const ka = nameKey(a), kb = nameKey(b);
  if (!ka || !kb) return false;
  if (ka === kb) return true;
  return Math.min(ka.length, kb.length) >= 6 && distance(ka, kb) <= 1;
}
