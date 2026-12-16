"use strict";
const codeAliases = new Map(Object.entries({
  py:"python", kt:"kotlin", yml:"yaml", "c++":"cpp", "c#":"csharp", cs:"csharp", md:"markdown",
}));
const codeStyles = new Set(
  "keyword atrule property tag variable deleted function boolean constant builtin number class-name operator url regex entity comment prolog doctype cdata string char attr-value inserted selector symbol".split(" ")
);
const codeCache = new Map();
function codeTokens(source, info) {
  if (!source || source.length > 20000) return null;
  const tag = info.trim().toLowerCase().split(/\s+/, 1)[0];
  const language = codeAliases.get(tag) || tag;
  if (!Object.hasOwn(Prism.languages, language)) return null;
  const key = language + "\u0000" + source;
  let tokens = codeCache.get(key);
  if (tokens) {
    codeCache.delete(key);
  } else {
    tokens = [];
    function append(token, inherited) {
      if (typeof token === "string") tokens.push({text:token, style:inherited});
      else if (Array.isArray(token)) token.forEach(child => append(child, inherited));
      else {
        const style = [token.type].concat(token.alias || []).find(name => codeStyles.has(name));
        append(token.content, style || inherited);
      }
    }
    try { append(Prism.tokenize(source, Prism.languages[language]), ""); }
    catch (_) { return null; }
    if (codeCache.size >= 8) codeCache.delete(codeCache.keys().next().value);
  }
  codeCache.set(key, tokens);
  return tokens;
}
