/**
 * TextMate scopes for Pog. Kept alongside the loader so a page that never
 * opens a Pog file downloads none of this grammar. Strings, templates and
 * JSX expressions recurse into the same rules as ordinary code.
 */
const ident = "[A-Za-z_][A-Za-z_0-9]*";
const expression = {
  begin: "\\{",
  end: "\\}",
  patterns: [{ include: "$self" }],
};
const escape = { name: "constant.character.escape.pog", match: "\\\\." };
const quoted = (delimiter: string, kind: string) => ({
  name: "string.quoted." + kind + ".pog",
  begin: delimiter,
  end: delimiter + "|$",
  patterns: [escape],
});

export default [
  {
    name: "pog",
    scopeName: "source.pog",
    patterns: [
      { name: "comment.line.double-slash.pog", match: "//.*$" },
      { name: "comment.block.pog", begin: "/\\*", end: "\\*/" },
      quoted('"', "double"),
      quoted("'", "single"),
      {
        name: "meta.template.pog",
        begin: "`",
        end: "`",
        patterns: [
          escape,
          { ...expression, name: "meta.embedded.expression.pog", begin: "\\$\\{" },
          { name: "string.quoted.other.template.pog", match: "[^`\\\\$]+|\\$" },
        ],
      },
      { name: "entity.name.tag.pog", match: "</" + ident + "\\s*>" },
      {
        begin: "(?<![A-Za-z_0-9])(<)(" + ident + ")(?![A-Za-z_0-9])(?=\\s|/?>|$)",
        end: "/?>",
        beginCaptures: {
          1: { name: "punctuation.definition.tag.begin.pog" },
          2: { name: "entity.name.tag.pog" },
        },
        endCaptures: { 0: { name: "punctuation.definition.tag.end.pog" } },
        patterns: [
          quoted('"', "double"),
          quoted("'", "single"),
          expression,
          { name: "entity.other.attribute-name.pog", match: "[A-Za-z_][A-Za-z_0-9-]*(?=\\s*=)" },
        ],
      },
      {
        match: "\\b(func|macro)\\s+(" + ident + ")",
        captures: {
          1: { name: "storage.type.function.pog" },
          2: { name: "entity.name.function.pog" },
        },
      },
      {
        match: "\\b(struct|interface|enum|type|error|mod)\\s+(" + ident + ")",
        captures: {
          1: { name: "storage.type.pog" },
          2: { name: "entity.name.type.pog" },
        },
      },
      {
        name: "entity.name.function.attribute.pog",
        match: "(?<=\\[)(?:cfg|test|derive|ignore|inline|allow|deprecated)\\b",
      },
      {
        name: "keyword.control.pog",
        match:
          "\\b(?:if|else|for|in|range|switch|match|case|default|return|break|continue|defer|spawn|select|async|import|export|from|as|is|comptime|package)\\b",
      },
      {
        name: "storage.modifier.pog",
        match: "\\b(?:var|const|readonly|inline|pure|func|chan|keyof|typeof|macro|wasm|rust|ts)\\b",
      },
      {
        name: "storage.type.pog",
        match:
          "\\b(?:bool|string|number|void|never|unknown|Json|Dict|Result|Bytes|Task|JsxNode)\\b",
      },
      { name: "constant.language.pog", match: "\\b(?:true|false|null|undefined|ok|err)\\b" },
      {
        name: "constant.numeric.pog",
        match:
          "\\b(?:0[xX][\\da-fA-F_]+|0[bB][01_]+|0[oO][0-7_]+|[0-9][0-9_]*(?:\\.[0-9_]+)?(?:[eE][+-]?[0-9_]+)?)\\b",
      },
      { name: "variable.other.pog", match: "\\$" + ident },
      { name: "entity.name.function.pog", match: "\\b" + ident + "(?=!?\\()" },
      { name: "entity.name.type.pog", match: "\\b[A-Z][A-Za-z_0-9]*\\b" },
      { name: "keyword.operator.pog", match: ":=|=>|->|<-|\\.\\.\\.?|[+*/%=!<>?&|~^-]" },
      expression,
    ],
  },
];
