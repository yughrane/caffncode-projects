// The kinds of file DocDrip knows. The page and the converter both use this list.

// File endings, and the kind each one is.
const ENDINGS = {
  docx: 'docx docm dotx dotm', odt: 'odt ott', fodt: 'fodt', pdf: 'pdf', epub: 'epub', fb2: 'fb2', html: 'html htm xhtml', rtf: 'rtf', txt: 'txt text log',
  xlsx: 'xlsx xlsm xltx xltm', csv: 'csv', tsv: 'tsv tab', pptx: 'pptx pptm ppsx potx',
  md: 'md markdown mdown mkd mkdn rmd qmd', ipynb: 'ipynb', latex: 'tex latex ltx', typst: 'typ', rst: 'rst', asciidoc: 'adoc asciidoc asc', org: 'org', djot: 'dj djot',
  mediawiki: 'wiki mediawiki', dokuwiki: 'dokuwiki', jira: 'jira', textile: 'textile', creole: 'creole', vimwiki: 'vimwiki', twiki: 'twiki', tikiwiki: 'tiki tikiwiki', muse: 'muse', t2t: 't2t',
  man: '1 2 3 4 5 6 7 8 man', mdoc: 'mdoc', pod: 'pod', opml: 'opml', docbook: 'dbk docbook', jats: 'jats', xml: 'xml', json: 'json',
  bibtex: 'bib bibtex', ris: 'ris',
  doc: 'doc dot', xls: 'xls xlt', ods: 'ods ots', ppt: 'ppt pps pot', odp: 'odp otp',
  jpg: 'jpg jpeg', png: 'png', webp: 'webp', gif: 'gif', svg: 'svg', heic: 'heic heif', tiff: 'tif tiff', bmp: 'bmp', avif: 'avif',
};
export const FROM = Object.fromEntries(Object.entries(ENDINGS).flatMap(([kind, endings]) => endings.split(' ').map((ending) => [ending, kind])));
export const PICTURES = ['jpg', 'png', 'webp', 'gif', 'svg', 'heic', 'tiff', 'bmp', 'avif'];

// Kinds that need the optional part, and the newer kind each one becomes on the way to any other.
export const NEWER = { doc: 'docx', xls: 'xlsx', ods: 'xlsx', ppt: 'pptx', odp: 'pptx' };

const DOCUMENTS = [['pdf', 'PDF'], ['docx', 'Word'], ['md', 'Markdown'], ['html', 'Web page'], ['epub', 'EPUB'], ['odt', 'OpenDocument'], ['rtf', 'Rich text'], ['txt', 'Plain text']];
const OFFICE = [['pptx', 'PowerPoint'], ['xlsx', 'Excel (tables only)'], ['csv', 'CSV (tables only)']];
const SOURCES = [['latex', 'LaTeX'], ['typst', 'Typst'], ['ipynb', 'Jupyter notebook'], ['rst', 'reStructuredText'], ['asciidoc', 'AsciiDoc'], ['org', 'Org mode'], ['djot', 'Djot'],
  ['mediawiki', 'MediaWiki'], ['dokuwiki', 'DokuWiki'], ['jira', 'Jira'], ['textile', 'Textile'], ['muse', 'Muse'], ['t2t', 'txt2tags'], ['haddock', 'Haddock'], ['man', 'Man page'],
  ['docbook', 'DocBook'], ['jats', 'JATS'], ['opml', 'OPML outline'], ['fb2', 'FictionBook'], ['fodt', 'Flat OpenDocument']];
const SEARCH = ['search', 'Searchable PDF'];
const CLEAN = ['clean', 'No hidden details'];
const CHANGES = [SEARCH, ['pick', 'Only some pages'], ['split', 'One PDF per page'], ['right', 'Turned right'], ['left', 'Turned left'], ['over', 'Upside down'], CLEAN];

// What a kind of file can become, as groups: other kinds, and changes that keep its kind.
export function choices(from) {
  const groups = PICTURES.includes(from) ? [['Change to', [['pdf', 'PDF'], ['jpg', 'JPG'], ['png', 'PNG']]], ['The words in it', [SEARCH, ...DOCUMENTS.slice(1), ...OFFICE.slice(1)]], ['Same file', ['jpg', 'png', 'webp'].includes(from) ? [CLEAN] : []]]
    : from === 'pdf' ? [['Documents', DOCUMENTS], ['Pictures', [['jpg', 'Pictures (JPG)'], ['png', 'Pictures (PNG)']]], ['Same file', CHANGES], ['Slides', OFFICE.slice(0, 1)], ['Wikis, code and publishing', SOURCES]]
      : [['Documents', DOCUMENTS], ['Same file', from === 'docx' || from === 'odt' ? [CLEAN] : []], ['Slides and tables', NEWER[from] === 'xlsx' ? OFFICE.map(([key, text]) => [key, text.replace(' (tables only)', '')]) : OFFICE], ['Wikis, code and publishing', SOURCES]];
  return groups.map(([name, list]) => [name, list.filter(([key]) => key !== from)]).filter(([, list]) => list.length);
}
