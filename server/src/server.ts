import {
  CompletionItem,
  CompletionItemKind,
  CompletionParams,
  createConnection,
  Diagnostic,
  DiagnosticSeverity,
  DidChangeConfigurationNotification,
  DocumentSymbolParams,
  HoverParams,
  InitializeParams,
  InitializeResult,
  Location,
  ProposedFeatures,
  Range,
  SymbolInformation,
  SymbolKind,
  TextDocumentChangeEvent,
  TextDocumentPositionParams,
  TextDocuments,
  TextDocumentSyncKind,
} from 'vscode-languageserver/node';
import { TextDocument } from 'vscode-languageserver-textdocument';

type WordDef = { name: string; detail: string; documentation?: string };

const KEYWORDS: WordDef[] = [
  { name: 'material', detail: 'Top-level material block' },
  { name: 'vertex', detail: 'Vertex shader block' },
  { name: 'fragment', detail: 'Fragment shader block' },
  { name: 'parameters', detail: 'Material parameters block' },
  { name: 'requires', detail: 'Requirements list' },
  { name: 'variantFilter', detail: 'Variant filter block' },
  { name: 'subpasses', detail: 'Subpass declarations block' },

  { name: 'shadingModel', detail: 'Shading model setting' },
  { name: 'blending', detail: 'Blending mode setting' },
  { name: 'culling', detail: 'Face culling setting' },
  { name: 'vertexDomain', detail: 'Vertex domain setting' },
  { name: 'interpolation', detail: 'Interpolation setting' },
  { name: 'doubleSided', detail: 'Double sided material toggle' },
  { name: 'depthWrite', detail: 'Depth write toggle' },
  { name: 'depthCulling', detail: 'Depth culling toggle' },
  { name: 'colorWrite', detail: 'Color write toggle' },
  { name: 'transparentShadow', detail: 'Transparent shadow toggle' },
];

const BUILTIN_TYPES: WordDef[] = [
  { name: 'bool', detail: 'bool' },
  { name: 'int', detail: 'int' },
  { name: 'uint', detail: 'uint' },
  { name: 'float', detail: 'float' },
  { name: 'float2', detail: 'vec2' },
  { name: 'float3', detail: 'vec3' },
  { name: 'float4', detail: 'vec4' },
  { name: 'mat3', detail: 'mat3' },
  { name: 'mat4', detail: 'mat4' },
  { name: 'sampler2d', detail: 'sampler2d' },
  { name: 'samplerExternal', detail: 'samplerExternal' },
  { name: 'samplerCube', detail: 'samplerCube' },
];

type ParsedDocument = {
  parameters: Map<string, { type?: string; range: Range }>;
  blocks: Array<{ name: string; range: Range }>;
  diagnostics: Diagnostic[];
  functions: Map<string, { kind: 'builtin' | 'user'; range?: Range }>;
};

// Properties extracted/confirmed from the Materials.md doc (JSONish syntax).
// Keys are case-sensitive.
const KNOWN_MATERIAL_KEYS = new Set([
  'name',
  'shadingModel',
  'parameters',
  'requires',
  'variantFilter',
  'variables',
  'vertexDomain',
  'interpolation',
  'blending',
  'transparency',
  'postLightingBlending',
  'culling',
  'doubleSided',
  'depthWrite',
  'depthCulling',
  'colorWrite',
  'maskThreshold',
  'specularAmbientOcclusion',
  'multiBounceAmbientOcclusion',
  'specularAntiAliasing',
  'specularAntiAliasingVariance',
  'specularAntiAliasingThreshold',
  'shadowMultiplier',
  'clearCoatIorChange',
  'flipUV',
  'visibility',
]);

const KNOWN_PARAMETER_OBJECT_KEYS = new Set([
  'name',
  'type',
  'size',
  'format',
  'precision',
]);

const ENUMS = {
  shadingModel: new Set(['lit', 'subsurface', 'cloth', 'unlit', 'specularGlossiness']),
  blending: new Set(['opaque', 'transparent', 'fade', 'add', 'masked', 'multiply', 'screen']),
  postLightingBlending: new Set(['opaque', 'transparent', 'add']),
  transparency: new Set(['default', 'twoPassesOneSide', 'twoPassesTwoSides']),
  culling: new Set(['none', 'front', 'back', 'frontAndBack']),
  vertexDomain: new Set(['object', 'world', 'view', 'device']),
  interpolation: new Set(['smooth', 'flat']),
  requires: new Set(['uv0', 'uv1', 'color', 'position', 'tangents']),
  variantFilter: new Set(['dynamicLighting', 'directionalLighting', 'shadowReceiver', 'skinning']),
} as const;

const MATERIAL_KEY_DOC: Record<string, string> = {
  name: 'Material name (string). If contains spaces, use quotes.',
  shadingModel: 'Shading model. One of: lit, subsurface, cloth, unlit, specularGlossiness.',
  blending: 'Blending mode. One of: opaque, transparent, fade, add, masked, multiply, screen.',
  postLightingBlending: 'Post lighting blending mode. One of: opaque, transparent, add.',
  transparency: 'Transparency mode. One of: default, twoPassesOneSide, twoPassesTwoSides.',
  culling: 'Culling mode. One of: none, front, back, frontAndBack.',
  vertexDomain: 'Vertex domain. One of: object, world, view, device.',
  interpolation: 'Interpolation mode. One of: smooth, flat.',
  parameters: 'Array of parameter objects: { type: <material param type>, name: <identifier>, ... }',
  requires: 'Array of required vertex attributes: uv0, uv1, color, position, tangents.',
  variantFilter: 'Array of variants to exclude: dynamicLighting, directionalLighting, shadowReceiver, skinning.',
  variables: 'Array of varying names (variables) passed from vertex to fragment.',
};

// Builtin function list (best-effort, extracted from doc snippets / common Filament material API).
// Note: this list can be expanded over time.
const BUILTIN_FUNCTIONS: Record<string, string> = {
  prepareMaterial: 'Built-in helper: initialize / prepare material inputs.',
  getUV0: 'Built-in helper: returns uv0 coordinates.',
  getUV1: 'Built-in helper: returns uv1 coordinates.',
  getWorldPosition: 'Built-in helper: returns world position (float3).',
  getWorldOffset: 'Built-in helper: returns world offset.',
  getWorldCameraPosition: 'Built-in helper: returns camera position in world space.',
  getPosition: 'Built-in helper: returns vertex position.',
  texture: 'GLSL sampler function.',
};

const BUILTIN_FUNCTION_SET = new Set(Object.keys(BUILTIN_FUNCTIONS));

// Parameter types from the Filament doc table (materialParamsTypes) and matc --reflect output.
const KNOWN_PARAMETER_TYPES = new Set([
  'bool',
  'bool2',
  'bool3',
  'bool4',
  'int',
  'int2',
  'int3',
  'int4',
  'uint',
  'uint2',
  'uint3',
  'uint4',
  'float',
  'float2',
  'float3',
  'float4',
  'mat3',
  'mat4',
  'sampler2d',
  'sampler2dArray',
  'samplerCubemap',
  'samplerExternal',
]);

function normalizeParamType(raw: string): { base: string; isArray: boolean } {
  const t = raw.trim();
  const m = /^([A-Za-z_][A-Za-z0-9_]*)(?:\s*\[[^\]]*\])?$/.exec(t);
  if (!m) return { base: t, isArray: false };
  const base = m[1];
  const isArray = /\[[^\]]*\]\s*$/.test(t);
  return { base, isArray };
}

function lower(s: string): string {
  return s.toLowerCase();
}

function diagnosticAt(doc: TextDocument, startOffset: number, endOffset: number, diag: Omit<Diagnostic, 'range'>): Diagnostic {
  return {
    ...diag,
    range: Range.create(doc.positionAt(startOffset), doc.positionAt(endOffset)),
  };
}

function wordRangeAt(text: string, offset: number): { start: number; end: number } | undefined {
  if (offset < 0 || offset > text.length) return;
  const isWordChar = (c: string) => /[A-Za-z0-9_]/.test(c);
  let start = offset;
  while (start > 0 && isWordChar(text[start - 1])) start--;
  let end = offset;
  while (end < text.length && isWordChar(text[end])) end++;
  if (start === end) return;
  return { start, end };
}

function offsetToPosition(doc: TextDocument, offset: number) {
  return doc.positionAt(offset);
}

type ExtractedMaterialKV = {
  key: string;
  keyStart: number;
  keyEnd: number;
  valueStart: number;
  valueEnd: number;
};

function scanMaterialRootPairs(text: string, materialBodyOffset: number): ExtractedMaterialKV[] {
  // Scan inside "material { ... }" body at depth 0 of that body.
  // We need to ignore strings and line/block comments.
  const pairs: ExtractedMaterialKV[] = [];
  let i = materialBodyOffset;
  let depthBrace = 0;
  let depthBracket = 0;
  let inString = false;
  let stringQuote: '"' | "'" = '"';
  let inLineComment = false;
  let inBlockComment = false;

  const isIdentStart = (c: string) => /[A-Za-z_]/.test(c);
  const isIdent = (c: string) => /[A-Za-z0-9_]/.test(c);

  while (i < text.length) {
    const ch = text[i];

    if (inLineComment) {
      if (ch === '\n') inLineComment = false;
      i++;
      continue;
    }
    if (inBlockComment) {
      if (ch === '*' && text[i + 1] === '/') {
        inBlockComment = false;
        i += 2;
      } else {
        i++;
      }
      continue;
    }
    if (inString) {
      if (ch === '\\') {
        i += 2;
        continue;
      }
      if (ch === stringQuote) {
        inString = false;
        i++;
        continue;
      }
      i++;
      continue;
    }

    // comments
    if (ch === '/' && text[i + 1] === '/') {
      inLineComment = true;
      i += 2;
      continue;
    }
    if (ch === '/' && text[i + 1] === '*') {
      inBlockComment = true;
      i += 2;
      continue;
    }

    // strings
    if (ch === '"' || ch === "'") {
      inString = true;
      stringQuote = ch as any;
      i++;
      continue;
    }

    // Track nesting
    if (ch === '{') depthBrace++;
    else if (ch === '}') {
      if (depthBrace === 0 && depthBracket === 0) {
        // end of material body (caller ensures this is right)
        break;
      }
      depthBrace = Math.max(0, depthBrace - 1);
    } else if (ch === '[') depthBracket++;
    else if (ch === ']') depthBracket = Math.max(0, depthBracket - 1);

    // Only consider pairs at material root: not nested in inner objects/arrays
    if (depthBrace === 0 && depthBracket === 0) {
      if (isIdentStart(ch)) {
        const keyStart = i;
        let keyEnd = i + 1;
        while (keyEnd < text.length && isIdent(text[keyEnd])) keyEnd++;
        // skip spaces
        let j = keyEnd;
        while (j < text.length && /\s/.test(text[j])) j++;
        if (text[j] === ':') {
          j++;
          while (j < text.length && /\s/.test(text[j])) j++;
          const valueStart = j;
          // Find value end: until comma at root, or end brace.
          let k = j;
          let localBrace = 0;
          let localBracket = 0;
          let localInString = false;
          let localQuote: '"' | "'" = '"';
          while (k < text.length) {
            const c = text[k];
            if (localInString) {
              if (c === '\\') {
                k += 2;
                continue;
              }
              if (c === localQuote) {
                localInString = false;
              }
              k++;
              continue;
            }
            if (c === '"' || c === "'") {
              localInString = true;
              localQuote = c as any;
              k++;
              continue;
            }
            if (c === '{') localBrace++;
            else if (c === '}') {
              if (localBrace === 0 && localBracket === 0) break;
              localBrace = Math.max(0, localBrace - 1);
            } else if (c === '[') localBracket++;
            else if (c === ']') localBracket = Math.max(0, localBracket - 1);
            if (localBrace === 0 && localBracket === 0 && c === ',') break;
            k++;
          }
          const valueEnd = k;
          pairs.push({
            key: text.slice(keyStart, keyEnd),
            keyStart,
            keyEnd,
            valueStart,
            valueEnd,
          });
          i = valueEnd;
          continue;
        }
      }
    }

    i++;
  }

  return pairs;
}

function parseArrayIdentifiers(raw: string): string[] {
  const s = raw.trim();
  const m = /^\[([\s\S]*)\]$/.exec(s);
  if (!m) return [];
  const inner = m[1];
  const out: string[] = [];
  for (const part of inner.split(',')) {
    const t = part.trim();
    if (!t) continue;
    const unquoted = t.replace(/^"(.*)"$/, '$1').replace(/^'(.*)'$/, '$1');
    if (unquoted) out.push(unquoted);
  }
  return out;
}

function readSimpleValueIdent(raw: string): string | undefined {
  const t = raw.trim();
  if (!t) return;
  const unquoted = t.replace(/^"(.*)"$/, '$1').replace(/^'(.*)'$/, '$1');
  const m = /^([A-Za-z_][A-Za-z0-9_]*)$/.exec(unquoted);
  return m ? m[1] : undefined;
}

function extractParameterObjects(text: string, paramsValue: string, paramsValueStartOffset: number): Array<{ name?: { value: string; start: number; end: number }; type?: { value: string; start: number; end: number } }> {
  // Minimal parser for: parameters : [ { type : float, name : metallic }, ... ]
  // We find occurrences of "{ ... }" at the first level of the parameters array.
  const out: Array<{ name?: { value: string; start: number; end: number }; type?: { value: string; start: number; end: number } }> = [];
  const arrMatch = /^\[([\s\S]*)\]$/.exec(paramsValue.trim());
  if (!arrMatch) return out;
  const inner = arrMatch[1];
  const base = paramsValueStartOffset + paramsValue.indexOf('[') + 1;

  let i = 0;
  let depth = 0;
  let startObj = -1;
  let inString = false;
  let quote: '"' | "'" = '"';
  while (i < inner.length) {
    const ch = inner[i];
    if (inString) {
      if (ch === '\\') {
        i += 2;
        continue;
      }
      if (ch === quote) inString = false;
      i++;
      continue;
    }
    if (ch === '"' || ch === "'") {
      inString = true;
      quote = ch as any;
      i++;
      continue;
    }
    if (ch === '{') {
      if (depth === 0) startObj = i;
      depth++;
    } else if (ch === '}') {
      depth = Math.max(0, depth - 1);
      if (depth === 0 && startObj >= 0) {
        const objStr = inner.slice(startObj, i + 1);
        const objBase = base + startObj;
        const getField = (field: string) => {
          // match: field : value
          const r = new RegExp(`\\b${field}\\b\\s*:\\s*([^,}\\n]+)`, 'm');
          const m = r.exec(objStr);
          if (!m) return;
          const rawVal = m[1].trim();
          const unquoted = rawVal.replace(/^"(.*)"$/, '$1').replace(/^'(.*)'$/, '$1');
          const fieldStart = objStr.indexOf(m[0]) + m[0].indexOf(rawVal);
          const start = objBase + fieldStart;
          const end = start + rawVal.length;
          return { value: unquoted, start, end };
        };
        out.push({ name: getField('name'), type: getField('type') });
        startObj = -1;
      }
    }
    i++;
  }
  return out;
}

function parseMat(doc: TextDocument): ParsedDocument {
  const text = doc.getText();
  const diagnostics: Diagnostic[] = [];
  const functions = new Map<string, { kind: 'builtin' | 'user'; range?: Range }>();

  for (const [name, documentation] of Object.entries(BUILTIN_FUNCTIONS)) {
    functions.set(name, { kind: 'builtin' });
  }

  // Heuristic: ensure a material block exists.
  if (!/\bmaterial\b\s*\{/.test(text)) {
    diagnostics.push(
      diagnosticAt(doc, 0, Math.min(text.length, 1), {
        severity: DiagnosticSeverity.Error,
        message: 'Missing required block: material { ... }',
        source: 'filament-mat',
      })
    );
  }

  // Block comment closure check (simple)
  // Count occurrences of /* and */ in text (not perfect but avoids common mistakes).
  const opens = (text.match(/\/\*/g) ?? []).length;
  const closes = (text.match(/\*\//g) ?? []).length;
  if (opens > closes) {
    const lastOpen = text.lastIndexOf('/*');
    const start = lastOpen >= 0 ? lastOpen : 0;
    diagnostics.push(
      diagnosticAt(doc, start, Math.min(text.length, start + 2), {
        severity: DiagnosticSeverity.Error,
        message: 'Unclosed block comment /* */',
        source: 'filament-mat',
      })
    );
  }

  // Quick-and-dirty brace balance diagnostics.
  const stack: number[] = [];
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '{') stack.push(i);
    else if (ch === '}') {
      if (stack.length === 0) {
        const p = offsetToPosition(doc, i);
        diagnostics.push({
          severity: DiagnosticSeverity.Error,
          message: 'Unexpected closing brace }',
          range: Range.create(p, { line: p.line, character: p.character + 1 }),
          source: 'filament-mat',
        });
      } else {
        stack.pop();
      }
    }
  }
  for (const openOffset of stack) {
    const p = offsetToPosition(doc, openOffset);
    diagnostics.push({
      severity: DiagnosticSeverity.Error,
      message: 'Unclosed opening brace {',
      range: Range.create(p, { line: p.line, character: p.character + 1 }),
      source: 'filament-mat',
    });
  }

  // Parse parameters from JSONish: parameters : [ { type : T, name : N, ... }, ... ]
  const parameters = new Map<string, { type?: string; range: Range }>();
  const blocks: Array<{ name: string; range: Range }> = [];

  // Record some top-level-ish blocks (material/vertex/fragment/parameters etc.)
  // This is heuristic; it works well enough for outline.
  const blockRe = /(^|\s)(material|vertex|fragment|parameters|requires|variantFilter|subpasses)\s*\{/g;
  let m: RegExpExecArray | null;
  while ((m = blockRe.exec(text))) {
    const name = m[2];
    const start = blockRe.lastIndex - 1; // '{'
    const startPos = offsetToPosition(doc, start);
    blocks.push({
      name,
      range: Range.create(startPos, startPos),
    });
  }

  // Parse and validate material root keys based on the doc.
  const materialMatch = /\bmaterial\b\s*\{/.exec(text);
  if (materialMatch) {
    const braceOffset = materialMatch.index + materialMatch[0].length - 1; // '{'
    const bodyOffset = braceOffset + 1;
    const pairs = scanMaterialRootPairs(text, bodyOffset);

    // unknown keys
    for (const p of pairs) {
      if (!KNOWN_MATERIAL_KEYS.has(p.key)) {
        diagnostics.push(
          diagnosticAt(doc, p.keyStart, p.keyEnd, {
            severity: DiagnosticSeverity.Warning,
            message: `Unknown material property: ${p.key}`,
            source: 'filament-mat',
          })
        );
      }
    }

    // enum validations (values are case-insensitive)
    for (const p of pairs) {
      if (p.key === 'shadingModel' || p.key === 'blending' || p.key === 'postLightingBlending' || p.key === 'transparency' || p.key === 'culling' || p.key === 'vertexDomain' || p.key === 'interpolation') {
        const raw = text.slice(p.valueStart, p.valueEnd);
        const ident = readSimpleValueIdent(raw);
        if (!ident) continue;
        const value = lower(ident);
        const allowed = (ENUMS as any)[p.key] as Set<string> | undefined;
        if (allowed && !allowed.has(value)) {
          diagnostics.push(
            diagnosticAt(doc, p.valueStart, p.valueEnd, {
              severity: DiagnosticSeverity.Error,
              message: `Invalid value for ${p.key}: ${ident}. Allowed: ${Array.from(allowed).join(', ')}`,
              source: 'filament-mat',
            })
          );
        }
      }

      if (p.key === 'requires' || p.key === 'variantFilter') {
        const raw = text.slice(p.valueStart, p.valueEnd);
        const list = parseArrayIdentifiers(raw);
        const allowed = (ENUMS as any)[p.key] as Set<string> | undefined;
        for (const item of list) {
          if (allowed && !allowed.has(item)) {
            // value comparison for these is case-sensitive in doc examples; keep strict
            const itemOffset = text.indexOf(item, p.valueStart);
            diagnostics.push(
              diagnosticAt(doc, itemOffset >= 0 ? itemOffset : p.valueStart, (itemOffset >= 0 ? itemOffset : p.valueStart) + item.length, {
                severity: DiagnosticSeverity.Error,
                message: `Invalid ${p.key} value: ${item}. Allowed: ${Array.from(allowed).join(', ')}`,
                source: 'filament-mat',
              })
            );
          }
        }
      }

      if (p.key === 'parameters') {
        const raw = text.slice(p.valueStart, p.valueEnd);
        const objs = extractParameterObjects(text, raw, p.valueStart);
        const seen = new Set<string>();

        for (const o of objs) {
          // validate keys inside object (best-effort)
          const objText = (() => {
            // This is not exact but good enough for unknown-key warning: look for "<ident> :" patterns.
            // We only do it when we have a slice.
            const start = Math.max(p.valueStart, (o.name?.start ?? o.type?.start ?? p.valueStart) - 80);
            const end = Math.min(p.valueEnd, (o.name?.end ?? o.type?.end ?? p.valueEnd) + 80);
            return text.slice(start, end);
          })();
          for (const km of objText.matchAll(/\b([A-Za-z_][A-Za-z0-9_]*)\b\s*:/g)) {
            const k = km[1];
            if (!KNOWN_PARAMETER_OBJECT_KEYS.has(k)) {
              // warn but don't attempt perfect range
              const off = text.indexOf(k, p.valueStart);
              diagnostics.push(
                diagnosticAt(doc, off >= 0 ? off : p.valueStart, (off >= 0 ? off : p.valueStart) + k.length, {
                  severity: DiagnosticSeverity.Warning,
                  message: `Unknown parameters object key: ${k}`,
                  source: 'filament-mat',
                })
              );
            }
          }

          if (!o.name || !o.name.value) {
            continue;
          }
          const name = o.name.value;
          if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
            diagnostics.push(
              diagnosticAt(doc, o.name.start, o.name.end, {
                severity: DiagnosticSeverity.Error,
                message: `Invalid parameter name (must be a valid GLSL identifier): ${name}`,
                source: 'filament-mat',
              })
            );
            continue;
          }
          if (seen.has(name)) {
            diagnostics.push(
              diagnosticAt(doc, o.name.start, o.name.end, {
                severity: DiagnosticSeverity.Error,
                message: `Duplicate parameter name: ${name}`,
                source: 'filament-mat',
              })
            );
            continue;
          }
          seen.add(name);

          const type = o.type?.value;
          if (type) {
            const { base } = normalizeParamType(type);
            if (!KNOWN_PARAMETER_TYPES.has(base)) {
              diagnostics.push(
                diagnosticAt(doc, o.type!.start, o.type!.end, {
                  severity: DiagnosticSeverity.Error,
                  message: `Unknown parameter type: ${type}`,
                  source: 'filament-mat',
                })
              );
            }
          }

          // Keep original type string (may include array suffix like float4[8])
          const startPos = offsetToPosition(doc, o.name.start);
          const endPos = offsetToPosition(doc, o.name.end);
          parameters.set(name, { type, range: Range.create(startPos, endPos) });
        }
      }
    }
  }

  // Parse user-defined GLSL functions inside vertex/fragment blocks.
  // We use a heuristic regex to find function definitions: <retType> <name>( ... ) {
  // Excludes control keywords like if/for/while/switch.
  const fnRe = /\b([A-Za-z_][A-Za-z0-9_]*)\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(([^)]*)\)\s*\{/g;
  let fm: RegExpExecArray | null;
  while ((fm = fnRe.exec(text))) {
    const retType = fm[1];
    const name = fm[2];
    if (['if', 'for', 'while', 'switch', 'return'].includes(retType)) continue;
    const nameOffset = fm.index + fm[0].indexOf(name);
    const startPos = offsetToPosition(doc, nameOffset);
    const endPos = offsetToPosition(doc, nameOffset + name.length);
    functions.set(name, { kind: 'user', range: Range.create(startPos, endPos) });
  }

  return { parameters, blocks, diagnostics, functions };
}

const connection = createConnection(ProposedFeatures.all);
const documents: TextDocuments<TextDocument> = new TextDocuments(TextDocument);

connection.onInitialize((_params: InitializeParams): InitializeResult => {
  const result: InitializeResult = {
    capabilities: {
      textDocumentSync: TextDocumentSyncKind.Incremental,
      completionProvider: {
        resolveProvider: false,
        triggerCharacters: ['.', '{', ' ', '\n'],
      },
      hoverProvider: true,
      definitionProvider: true,
      documentSymbolProvider: true,
    },
  };
  return result;
});

connection.onInitialized(() => {
  connection.client.register(DidChangeConfigurationNotification.type, undefined);
});

documents.onDidChangeContent((change: TextDocumentChangeEvent<TextDocument>) => {
  const parsed = parseMat(change.document);
  connection.sendDiagnostics({ uri: change.document.uri, diagnostics: parsed.diagnostics });
});

connection.onCompletion((params: CompletionParams): CompletionItem[] => {
  const doc = documents.get(params.textDocument.uri);
  if (!doc) return [];
  const parsed = parseMat(doc);
  const text = doc.getText();
  const offset = doc.offsetAt(params.position);
  const before = text.slice(0, offset);

  const items: CompletionItem[] = [];

  const pushEnum = (labels: Iterable<string>, kind: CompletionItemKind = CompletionItemKind.EnumMember) => {
    for (const v of labels) {
      items.push({ label: v, kind });
    }
  };

  // Context-aware completions (best-effort):
  // - after "<key> :" suggest enum values
  // - inside requires/variantFilter arrays suggest allowed items
  // - inside parameters object suggest keys/type values
  const afterColonKey = /\b([A-Za-z_][A-Za-z0-9_]*)\s*:\s*[^\n]*$/.exec(before.split(/\r?\n/).pop() ?? '');
  const key = afterColonKey?.[1];
  if (key && (ENUMS as any)[key]) {
    pushEnum((ENUMS as any)[key] as Set<string>);
  }
  if (key === 'requires') pushEnum(ENUMS.requires, CompletionItemKind.Value);
  if (key === 'variantFilter') pushEnum(ENUMS.variantFilter, CompletionItemKind.Value);
  if (key === 'parameters') {
    // Suggest parameter object keys and common type values
    for (const k of Array.from(KNOWN_PARAMETER_OBJECT_KEYS)) {
      items.push({ label: k, kind: CompletionItemKind.Property });
    }
    pushEnum(KNOWN_PARAMETER_TYPES, CompletionItemKind.TypeParameter);
  }

  // Also suggest known material keys when typing inside material block
  for (const k of Array.from(KNOWN_MATERIAL_KEYS)) {
    items.push({
      label: k,
      kind: CompletionItemKind.Property,
      detail: 'material property',
    });
  }

  for (const kw of KEYWORDS) {
    items.push({
      label: kw.name,
      kind: CompletionItemKind.Keyword,
      detail: kw.detail,
      documentation: kw.documentation,
    });
  }
  for (const ty of BUILTIN_TYPES) {
    items.push({
      label: ty.name,
      kind: CompletionItemKind.TypeParameter,
      detail: ty.detail,
    });
  }
  for (const [name, def] of parsed.parameters) {
    items.push({
      label: name,
      kind: CompletionItemKind.Variable,
      detail: def.type ? `parameter: ${def.type}` : 'parameter',
    });
  }

  // Functions: builtin vs user-defined
  for (const [name, info] of parsed.functions) {
    items.push({
      label: name,
      kind: CompletionItemKind.Function,
      detail: info.kind === 'builtin' ? 'built-in function' : 'user-defined function',
      documentation: info.kind === 'builtin' ? BUILTIN_FUNCTIONS[name] : undefined,
    });
  }

  return items;
});

connection.onHover((params: HoverParams) => {
  const doc = documents.get(params.textDocument.uri);
  if (!doc) return null;
  const text = doc.getText();
  const offset = doc.offsetAt(params.position);
  const wr = wordRangeAt(text, offset);
  if (!wr) return null;
  const word = text.slice(wr.start, wr.end);

  const kw = KEYWORDS.find((k) => k.name === word);
  if (kw) {
    return {
      contents: {
        kind: 'markdown',
        value: `**${kw.name}**\n\n${kw.detail}`,
      },
    };
  }
  const ty = BUILTIN_TYPES.find((t) => t.name === word);
  if (ty) {
    return {
      contents: {
        kind: 'markdown',
        value: `**${ty.name}**\n\n类型：${ty.detail}`,
      },
    };
  }

  if (KNOWN_MATERIAL_KEYS.has(word)) {
    return {
      contents: {
        kind: 'markdown',
        value: `**${word}**\n\n${MATERIAL_KEY_DOC[word] ?? 'Material property'}`,
      },
    };
  }

  for (const [k, set] of Object.entries(ENUMS)) {
    if ((set as Set<string>).has(word) || (set as Set<string>).has(lower(word))) {
      return {
        contents: {
          kind: 'markdown',
          value: `**${word}**\n\nEnum value of \`${k}\`.`,
        },
      };
    }
  }

  const parsed = parseMat(doc);
  const param = parsed.parameters.get(word);
  if (param) {
    return {
      contents: {
        kind: 'markdown',
        value: `**${word}**\n\n参数：\`${param.type ?? 'unknown'}\``,
      },
    };
  }

  const fn = parsed.functions.get(word);
  if (fn) {
    if (fn.kind === 'builtin') {
      return {
        contents: {
          kind: 'markdown',
          value: `**${word}**\n\nBuilt-in function.\n\n${BUILTIN_FUNCTIONS[word] ?? ''}`,
        },
      };
    }
    return {
      contents: {
        kind: 'markdown',
        value: `**${word}**\n\nUser-defined function (in this document).`,
      },
    };
  }

  return null;
});

connection.onDefinition((params: TextDocumentPositionParams): Location[] => {
  const doc = documents.get(params.textDocument.uri);
  if (!doc) return [];
  const text = doc.getText();
  const offset = doc.offsetAt(params.position);
  const wr = wordRangeAt(text, offset);
  if (!wr) return [];
  const word = text.slice(wr.start, wr.end);

  const parsed = parseMat(doc);
  const def = parsed.parameters.get(word);
  if (def) return [Location.create(doc.uri, def.range)];

  const fn = parsed.functions.get(word);
  if (fn && fn.kind === 'user' && fn.range) {
    return [Location.create(doc.uri, fn.range)];
  }

  return [];
});

connection.onDocumentSymbol((params: DocumentSymbolParams): SymbolInformation[] => {
  const doc = documents.get(params.textDocument.uri);
  if (!doc) return [];
  const parsed = parseMat(doc);

  const symbols: SymbolInformation[] = [];

  for (const b of parsed.blocks) {
    symbols.push({
      name: b.name,
      kind: SymbolKind.Namespace,
      location: Location.create(doc.uri, b.range),
    });
  }

  for (const [name, def] of parsed.parameters) {
    symbols.push({
      name,
      kind: SymbolKind.Variable,
      location: Location.create(doc.uri, def.range),
      containerName: 'parameters',
    });
  }

  return symbols;
});

documents.listen(connection);
connection.listen();
