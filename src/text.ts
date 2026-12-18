/** Small, dependency-free text utilities. Behaviour mirrors `memodb.text` in Python. */

const TOKEN_RE = /[a-z0-9]+/g;

/** A deliberately small stop-word list (English + Italian), identical to the Python one. */
export const STOPWORDS: ReadonlySet<string> = new Set(
  `
  a an and are as at be been but by for from has have he her his i if in into is it
  its me my of on or our she so that the their them they this to was we were what
  when where which who whom why will with you your do does did not no yes can
  il lo la i gli le un uno una di da in con su per tra fra e ed o ma se che chi cui
  non si mi ti ci vi del della dei degli delle al allo alla ai agli alle dal dalla
  nel nella nei negli nelle sul sulla sono sei siamo siete era erano ho hai ha
  abbiamo avete hanno come quando dove perche questo questa quello quella io tu lui
  lei noi voi loro mio mia tuo tua suo sua
  `
    .split(/\s+/)
    .filter(Boolean),
);

/** Lower-case and strip accents ("Perché" -> "perche"). */
export function normalize(text: string): string {
  return text.toLowerCase().normalize("NFKD").replace(/\p{Mn}/gu, "");
}

export function tokenize(text: string, dropStopwords = true): string[] {
  const tokens = normalize(text).match(TOKEN_RE) ?? [];
  return dropStopwords ? tokens.filter((t) => !STOPWORDS.has(t)) : tokens;
}

const SUFFIXES = ["ations", "ation", "ingly", "ments", "ment", "ness", "ies", "ing", "ed", "es", "s"];

/** Crude suffix stripper so "memories"/"memory" or "ricordi"/"ricordo" collide. */
export function stem(token: string): string {
  if (token.length <= 4) return token;
  for (const suffix of SUFFIXES) {
    if (token.endsWith(suffix) && token.length - suffix.length >= 3) {
      return token.slice(0, -suffix.length);
    }
  }
  if ("aeio".includes(token[token.length - 1]) && token.length > 4) return token.slice(0, -1);
  return token;
}

export function keywordTerms(text: string): Set<string> {
  return new Set(tokenize(text).map(stem));
}
