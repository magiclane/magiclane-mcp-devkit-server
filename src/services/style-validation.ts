/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import { Ajv2020 } from 'ajv/dist/2020.js';
import type { ErrorObject, ValidateFunction } from 'ajv';
import addFormatsModule from 'ajv-formats';
import type { FormatsPluginOptions } from 'ajv-formats';
import engineStyleSchema from '../resources/engine-style.schema.json' with { type: 'json' };
import { STYLE_DOCS, STYLE_LIMITS, STYLE_SCHEMA, STYLE_VALIDATION } from '../config/constants.js';
import type { ValidateStyleParameters } from '../schemas/styles/validate-style-parameters.js';
import type { ErrorResponse } from '../types/index.js';
import { isErrorResponse } from '../types/index.js';
import type { RequestDeps } from '../utils/requests.js';
import { cutShort as shortText, quotedName as quotedText } from '../utils/untrusted-text.js';
import { getStyle } from './styles.js';
import { hasStyleSection, readStyleFile } from './style-files.js';

/** One schema violation, with its location. */
export interface StyleProblem {
  /** JSON Pointer-like path of the failing value (""= document root). */
  path: string;
  keyword: string;
  message: string;
  /** The schema's own parameters for the failing keyword (e.g. the allowed enum values). */
  params?: Record<string, unknown>;
}

/**
 * The kinds of warnings: an empty filter, and the rules the schema lists as ones it cannot
 * express that are checked here (see {@link checkLayers}).
 */
export type StyleWarningKind =
  | 'empty-filter'
  | 'layer-id-order'
  | 'unknown-group'
  | 'group-parent'
  | 'unknown-icon'
  | 'duplicate-icon-id'
  | 'zoom-range'
  | 'undeclared-source';

/**
 * One JSON Patch (RFC 6902) operation of a fix: `test` checks that a value is still the one the
 * check found, so the patch fails instead of changing another layer once the layers have moved.
 */
export type StyleFixOperation =
  { op: 'test'; path: string; value: Record<string, unknown> } | { op: 'remove'; path: string };

/**
 * Something to fix in a style. `fix` is a JSON Patch that changes nothing on the map, starting
 * with a `test` of what it changes. Without one, `askUser` says whose the change is: true when
 * every fix would change the map and the user decides, false when the message names the change
 * to make.
 */
export interface StyleWarning {
  kind: StyleWarningKind;
  /** JSON Pointer of the layer, or of the group or image the warning is about. */
  path: string;
  /** The layer's id, or null when it has no finite numeric id or the warning is not about a layer. */
  layerId: number | null;
  /** The layer's COMMENT (its name in Studio), or null. */
  layerName: string | null;
  message: string;
  askUser: boolean;
  fix?: StyleFixOperation[];
}

/** Result of validate_style. */
export interface StyleValidationReport {
  valid: boolean;
  schemaId: string;
  problems: StyleProblem[];
  /** Problems counted but not listed (over maxProblems). */
  truncated: number;
  notes: string[];
  /**
   * What to fix in the layers, each with its fix. Fix them before
   * saving, also when they come from a template.
   */
  warnings: StyleWarning[];
  /** warnings counted but not listed (over STYLE_VALIDATION.MAX_LAYER_WARNINGS). */
  warningsTruncated: number;
  /** The rules the schema cannot express. {@link checkLayers} checks some of them; the rest are Studio's or the map's. */
  checksNotInSchema: string[];
  source: { kind: 'data' | 'path' | 'id'; ref?: string };
}

/**
 * The published schema sets top-level `additionalProperties: false` and declares no
 * `metadata`, but the server accepts a top-level `metadata` section (Studio writes
 * one) and undeclared top-level keys. The bundled schema is therefore relaxed at the
 * top level only, and unknown top-level keys are reported as notes instead.
 */
function relaxedSchema(): Record<string, unknown> {
  const schema = structuredClone(engineStyleSchema) as Record<string, unknown>;
  schema.additionalProperties = true;
  return schema;
}

/** One per-type rule of the bundled schema: `if` the layer has this type, its paint as Studio offers it. */
interface LayerTypeRule {
  if: { properties: { type: { const?: string } } };
  then: { properties: { paint: { 'x-studio-paint'?: string[] } } };
}

/** The layer types the schema knows: the server's own words, safe to put in a sentence as they are. */
const LAYER_TYPES: ReadonlySet<string> = new Set(engineStyleSchema.$defs.layer.properties.type.enum);

/** The paint properties Studio offers for each layer type (the schema's "x-studio-paint"). */
const PAINT_BY_TYPE: ReadonlyMap<string, ReadonlySet<string>> = new Map(
  (engineStyleSchema.$defs.layer.allOf as unknown as LayerTypeRule[]).flatMap((rule) => {
    const names = rule.then.properties.paint['x-studio-paint'];
    const type = rule.if.properties.type.const;
    return names && type ? [[type, new Set(names)] as const] : [];
  })
);

/** Every paint property name the schema declares, whatever the layer type. */
const PAINT_NAMES: ReadonlySet<string> = new Set(Object.keys(engineStyleSchema.$defs.paint.properties));

/** The ajv-formats plugin function. */
export type FormatsPlugin = (ajv: Ajv2020, opts?: FormatsPluginOptions) => Ajv2020;

/**
 * ajv-formats is CommonJS. Under NodeNext (tsx, the tests) its default import is the module
 * object, whose `default` is the plugin; in the Rollup bundle it is the plugin itself.
 */
export function resolveFormatsPlugin(mod: unknown): FormatsPlugin {
  return (mod as { default?: FormatsPlugin }).default ?? (mod as FormatsPlugin);
}

const addFormats = resolveFormatsPlugin(addFormatsModule);

/** Compiles the relaxed engine style schema; `allErrors` false stops at the first problem. */
function compile(allErrors: boolean): ValidateFunction {
  const ajv = new Ajv2020({ allErrors, strict: false, allowUnionTypes: true });
  addFormats(ajv);
  return ajv.compile(relaxedSchema());
}

let compiled: ValidateFunction | undefined;
let compiledFirstProblem: ValidateFunction | undefined;

/** The validator that lists every problem. Compiles the bundled schema once per process. */
export function getValidator(): ValidateFunction {
  compiled ??= compile(true);
  return compiled;
}

/**
 * The validator that stops at the first problem, for documents too large for the full report
 * (STYLE_VALIDATION). Its work grows with the size of the document only, however wrong the
 * document is. Compiled on first use, once per process.
 */
export function getFirstProblemValidator(): ValidateFunction {
  compiledFirstProblem ??= compile(false);
  return compiledFirstProblem;
}

/**
 * Whether a JSON value holds more than `limit` values, itself included: every object, array,
 * string, number, boolean and null counts as one. The walk stops as soon as the answer is
 * known, so a huge document costs no more to measure than one just over the limit.
 */
export function hasMoreValuesThan(root: unknown, limit: number): boolean {
  let seen = 0;
  const pending: unknown[] = [root];
  while (pending.length > 0) {
    const value = pending.pop();
    seen++;
    const children = typeof value === 'object' && value !== null ? Object.values(value) : [];
    // Counted so far, waiting to be counted, and about to wait.
    if (seen + pending.length + children.length > limit) return true;
    for (const child of children) pending.push(child);
  }
  return false;
}

/** The bundled schema's `$id` (type-checked: a refreshed schema without one fails the build). */
export const STYLE_SCHEMA_ID: string = engineStyleSchema.$id;

/** The rules the schema cannot express, listed by the schema itself. */
const CHECKS_NOT_IN_SCHEMA: string[] = engineStyleSchema['x-checks-not-in-schema'];

/**
 * The top-level keys a document may have without a warning: the sections, plus every other
 * key the schema declares at the top level (COMMENT).
 */
const KNOWN_TOP_LEVEL_KEYS: ReadonlySet<string> = new Set([
  ...STYLE_LIMITS.REQUIRED_SECTIONS,
  ...STYLE_LIMITS.OPTIONAL_SECTIONS,
  ...Object.keys(engineStyleSchema.properties),
]);

/** The bundled schema, unmodified, for the MCP resource. */
export function getBundledSchema(): Record<string, unknown> {
  return engineStyleSchema as Record<string, unknown>;
}

/** `value[key]` when `value` is an object (not an array), else undefined. */
function child(value: unknown, key: string): unknown {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)[key]
    : undefined;
}

/** `value` when it is an array, else no items. */
function items(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

/** A value taken from a style, for a sentence: see {@link shortText}; at most STYLE_VALIDATION.MAX_QUOTED_NAME characters. */
function cutShort(text: string): string {
  return shortText(text, STYLE_VALIDATION.MAX_QUOTED_NAME);
}

/** A name taken from a style, for a sentence: see {@link quotedText}; at most STYLE_VALIDATION.MAX_QUOTED_NAME characters. */
export function quotedName(name: string): string {
  return quotedText(name, STYLE_VALIDATION.MAX_QUOTED_NAME);
}

/** A layer's COMMENT, quoted and cut short, or "" when it has none. */
function layerName(layer: unknown): string {
  const name = child(layer, 'COMMENT');
  return typeof name === 'string' ? ` ${quotedName(name)}` : '';
}

/** A filter's condition for a message: whatever the style holds there, a word or any other JSON value. */
function conditionText(condition: unknown): string {
  return typeof condition === 'string' ? quotedName(condition) : cutShort(JSON.stringify(condition ?? null));
}

/** A layer's type for a message: one of the schema's own words as it is, anything else as a quoted name. */
function layerTypeText(type: unknown): string {
  if (typeof type !== 'string') return '';
  return ` (${LAYER_TYPES.has(type) ? type : quotedName(type)})`;
}

/**
 * The `id` of a layer or group, when it is a finite number. JSON has no Infinity, but a number too
 * large for a double (`1e400`) parses as one; such an id is reported as none, in a warning's
 * `layerId` and in its message.
 */
function finiteId(subject: unknown): number | undefined {
  const id = child(subject, 'id');
  return typeof id === 'number' && Number.isFinite(id) ? id : undefined;
}

/** The id of a layer or group, for a message: " id 212", or "" when it has no finite numeric id. */
function idText(subject: unknown): string {
  const id = finiteId(subject);
  return id === undefined ? '' : ` id ${id}`;
}

/**
 * The warning for a layer whose filter has an empty expression list. Studio cannot read
 * such a filter: it marks the layer "Filter unreadable" and keeps the filter as it is. Several
 * shared templates have one, so a style made from them starts with the warning. With condition
 * "all" or "none" every feature passes (the engine style schema says so for an empty list), so
 * removing the filter is the fix, guarded by a test of the filter: applied after the layers have
 * moved, it fails rather than remove another layer's filter. Otherwise the layer draws nothing
 * and removing the filter would make it draw, so the user decides.
 */
function emptyFilterWarning(at: string, layer: unknown): StyleWarning {
  const name = child(layer, 'COMMENT');
  const filter = child(layer, 'filter');
  const condition = child(filter, 'condition');
  const head =
    `${layerHead(layer)}its filter has ` + 'an empty expression list, which Studio shows as "Filter unreadable". ';
  const base = {
    kind: 'empty-filter' as const,
    path: at,
    layerId: finiteId(layer) ?? null,
    layerName: typeof name === 'string' ? name : null,
  };
  if (condition === 'all' || condition === 'none') {
    return {
      ...base,
      message:
        head +
        `With condition "${condition}" every feature passes, as with no filter, so removing the filter changes ` +
        'nothing on the map: apply "fix" (a JSON Patch that first tests the filter is still this one).',
      askUser: false,
      fix: [
        // An empty expression list was read from it, so the filter is an object.
        { op: 'test', path: `${at}/filter`, value: filter as Record<string, unknown> },
        { op: 'remove', path: `${at}/filter` },
      ],
    };
  }
  return {
    ...base,
    message:
      head +
      `With condition ${conditionText(condition)} no feature passes, so the layer draws nothing. Removing ` +
      'the filter would make it draw: ask the user whether to remove the filter or the layer.',
    askUser: true,
  };
}

/**
 * A warning with no patch and no question for the user: the message names the change to make.
 *
 * @param subject - The layer the warning is about, or undefined for a group or an image
 */
function plainWarning(kind: StyleWarningKind, at: string, subject: unknown, message: string): StyleWarning {
  const name = child(subject, 'COMMENT');
  return {
    kind,
    path: at,
    layerId: finiteId(subject) ?? null,
    layerName: typeof name === 'string' ? name : null,
    message,
    askUser: false,
  };
}

/** A layer for the start of a message: `Layer id 212 "Parks" (polygon): `. */
function layerHead(layer: unknown): string {
  return `Layer${idText(layer)}${layerName(layer)}${layerTypeText(child(layer, 'type'))}: `;
}

/**
 * The ids of the groups whose `parent_id` leads back to the group itself. One walk along each
 * chain of parents, every group visited once, so the work grows with the number of groups only.
 *
 * @param parentOf - Each group's parent, for the groups whose parent is a group
 */
function groupsInCycles(parentOf: ReadonlyMap<number, number>): Set<number> {
  const state = new Map<number, 'open' | 'done'>();
  const inCycle = new Set<number>();
  for (const start of parentOf.keys()) {
    const path: number[] = [];
    let at: number | undefined = start;
    while (at !== undefined && !state.has(at)) {
      state.set(at, 'open');
      path.push(at);
      at = parentOf.get(at);
    }
    // The walk came back to a group of this same walk: from there on, the path is a cycle.
    if (at !== undefined && state.get(at) === 'open') {
      for (const id of path.slice(path.indexOf(at))) inCycle.add(id);
    }
    for (const id of path) state.set(id, 'done');
  }
  return inCycle;
}

/** A maxzoom as its number: the schema takes it as text too ("17"). Anything else is undefined. */
function zoomNumber(value: unknown): number | undefined {
  if (typeof value === 'number') return value;
  return typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : undefined;
}

/** The first image a layer's `icon` names that is not among `iconIds`; "" names no image. */
function missingIcon(layer: unknown, iconIds: ReadonlySet<string>): string | undefined {
  const stops = items(child(child(child(child(layer, 'paint'), 'icon'), 'icon_stops'), 'icon_stop'));
  for (const stop of stops) {
    const name = child(stop, 'custom_icon');
    if (typeof name === 'string' && name !== '' && !iconIds.has(name)) return name;
  }
  return undefined;
}

/** What the walk over the layers finds: the notes that need no change, and the warnings. */
export interface LayerChecks {
  /** Paint Studio does not offer for the layer's type; capped, then one line counts the rest. */
  notes: string[];
  /** At most STYLE_VALIDATION.MAX_LAYER_WARNINGS. */
  warnings: StyleWarning[];
  /** warnings counted but not listed. */
  warningsTruncated: number;
}

/**
 * Checks what the schema accepts but a style should not have, in one walk. Each list holds at
 * most STYLE_VALIDATION.MAX_LAYER_WARNINGS entries.
 *
 * Notes (leave them): paint properties Studio does not offer for the layer's type, which Studio
 * hides.
 *
 * Warnings (fix them): filters with an empty expression list, which Studio flags, and those of
 * the rules the schema lists as ones it cannot express (`x-checks-not-in-schema`) that need
 * only the document's own values:
 * - each layer id is lower than the one before, and the last is 1 (the first break per scheme);
 * - a layer's `group_id` names a group, and a group's `parent_id` another group, with no cycle;
 * - a `custom_icon` other than "" names an image of `icons_section`, whose ids are unique;
 * - `minzoom` is not above `maxzoom`;
 * - a layer with source "satelliteExternal" has that source declared in `sources_list`.
 * A value of the wrong type is the schema's to report, and is passed over here. Not checked:
 * that the background layer comes last, whether an image or a font is a real file, and their sizes.
 */
export function checkLayers(data: unknown): LayerChecks {
  const max = STYLE_VALIDATION.MAX_LAYER_WARNINGS;
  const notes: string[] = [];
  const warnings: StyleWarning[] = [];
  let unlistedNotes = 0;
  let unlistedWarnings = 0;
  /** Lists a warning, or counts it once the list is full; the warning is built only when listed. */
  const warn = (build: () => StyleWarning): void => {
    if (warnings.length >= max) unlistedWarnings++;
    else warnings.push(build());
  };

  const iconIds = new Set<string>();
  for (const [i, icon] of items(child(child(data, 'icons_section'), 'icons')).entries()) {
    const id = child(icon, 'id');
    if (typeof id !== 'string') continue;
    if (iconIds.has(id)) {
      warn(() =>
        plainWarning(
          'duplicate-icon-id',
          `/icons_section/icons/${i}`,
          undefined,
          `Image ${quotedName(id)} is in icons_section more than once, and image ids are unique: remove the ` +
            'copy, or give it an id of its own.'
        )
      );
    }
    iconIds.add(id);
  }
  const satelliteDeclared = items(child(child(data, 'sources_list'), 'sources')).some(
    (source) => child(child(source, 'composite'), 'type') === 'satelliteExternal'
  );

  for (const [s, scheme] of items(child(child(data, 'map_schemes_section'), 'map_schemes')).entries()) {
    const groups = items(child(child(scheme, 'groups_section'), 'groups'));
    const groupIds = new Set(groups.map((group) => child(group, 'id')).filter((id) => typeof id === 'number'));
    const parentOf = new Map<number, number>();
    for (const group of groups) {
      const id = child(group, 'id');
      const parent = child(group, 'parent_id');
      if (typeof id === 'number' && typeof parent === 'number' && groupIds.has(parent)) parentOf.set(id, parent);
    }
    const cycles = groupsInCycles(parentOf);
    for (const [g, group] of groups.entries()) {
      const id = child(group, 'id');
      const parent = child(group, 'parent_id');
      if (typeof parent !== 'number') continue;
      const at = `/map_schemes_section/map_schemes/${s}/groups_section/groups/${g}`;
      const head = `Group${idText(group)}: `;
      if (!groupIds.has(parent)) {
        warn(() =>
          plainWarning(
            'group-parent',
            at,
            undefined,
            `${head}its parent_id ${parent} names no group in groups_section.groups. Use the id of a group ` +
              'that exists, or leave parent_id out for a group that sits in no other.'
          )
        );
      } else if (typeof id === 'number' && cycles.has(id)) {
        warn(() =>
          plainWarning(
            'group-parent',
            at,
            undefined,
            `${head}following parent_id from it leads back to it, and a group cannot sit inside itself. ` +
              'Change a parent_id on that way so that it ends at a group with no parent.'
          )
        );
      }
    }

    const layers = items(child(child(scheme, 'definition'), 'layers'));
    let idBefore: number | undefined;
    let orderBroken = false;
    for (const [l, layer] of layers.entries()) {
      const at = `/map_schemes_section/map_schemes/${s}/definition/layers/${l}`;
      const type = child(layer, 'type');
      const id = child(layer, 'id');
      if (typeof id === 'number') {
        const before = idBefore;
        if (before !== undefined && id >= before && !orderBroken) {
          // Once per scheme: one layer out of place puts every later comparison in doubt.
          orderBroken = true;
          warn(() =>
            plainWarning(
              'layer-id-order',
              at,
              layer,
              `${layerHead(layer)}its id is not lower than the id of the layer before it (${before}). Ids go ` +
                'down from each layer to the next and end at 1, with gaps allowed: give this layer an id between ' +
                'those of the layers beside it, or give new ids to the layers from here down. Only the first such ' +
                'layer is listed.'
            )
          );
        }
        idBefore = id;
        if (l === layers.length - 1 && id !== 1) {
          warn(() =>
            plainWarning(
              'layer-id-order',
              at,
              layer,
              `${layerHead(layer)}it is the last layer and its id is not 1. Ids go down from each layer to the ` +
                'next and end at 1: give the last layer id 1.'
            )
          );
        }
      }
      const groupId = child(layer, 'group_id');
      if (typeof groupId === 'number' && !groupIds.has(groupId)) {
        warn(() =>
          plainWarning(
            'unknown-group',
            at,
            layer,
            `${layerHead(layer)}its group_id ${groupId} names no group in groups_section.groups. Use the id of a ` +
              'group that exists, or add the group.'
          )
        );
      }
      const minzoom = child(layer, 'minzoom');
      const maxzoom = zoomNumber(child(layer, 'maxzoom'));
      if (typeof minzoom === 'number' && maxzoom !== undefined && minzoom > maxzoom) {
        warn(() =>
          plainWarning(
            'zoom-range',
            at,
            layer,
            `${layerHead(layer)}its minzoom (${minzoom}) is above its maxzoom (${maxzoom}). minzoom must not be ` +
              'above maxzoom: correct the one that is wrong.'
          )
        );
      }
      if (child(layer, 'source') === 'satelliteExternal' && !satelliteDeclared) {
        warn(() =>
          plainWarning(
            'undeclared-source',
            at,
            layer,
            `${layerHead(layer)}its source is "satelliteExternal", which sources_list does not declare, so the ` +
              'layer draws nothing. Add an entry to sources_list.sources whose composite.type is ' +
              '"satelliteExternal", or copy one from a style that has it.'
          )
        );
      }
      const missing = missingIcon(layer, iconIds);
      if (missing !== undefined) {
        warn(() =>
          plainWarning(
            'unknown-icon',
            at,
            layer,
            `${layerHead(layer)}its icon names the image ${quotedName(missing)}, which icons_section.icons does ` +
              'not hold, so the map draws its default marker there. Name an image the style holds, or add the ' +
              'image to icons_section (image data cannot be invented: copy it from a style, or add the file in Studio).'
          )
        );
      }
      const offered = typeof type === 'string' ? PAINT_BY_TYPE.get(type) : undefined;
      const paint = child(layer, 'paint');
      const others =
        offered && typeof paint === 'object' && paint !== null
          ? Object.keys(paint).filter((key) => PAINT_NAMES.has(key) && !offered.has(key))
          : [];
      if (others.length > 0 && notes.length >= max) unlistedNotes++;
      else if (others.length > 0) {
        notes.push(
          `${at} (${type as string}${layerName(layer)}) has paint that Studio does not offer for this layer type: ` +
            `${others.map((key) => `"${key}"`).join(', ')}. Studio does not show such properties, and several ` +
            'shared templates have them. Leave them unless the user asks to remove them.'
        );
      }
      const expression = child(child(layer, 'filter'), 'expression');
      if (Array.isArray(expression) && expression.length === 0) warn(() => emptyFilterWarning(at, layer));
    }
  }
  if (unlistedNotes > 0) notes.push(`…and ${unlistedNotes} more like these.`);
  return { notes, warnings, warningsTruncated: unlistedWarnings };
}

/** The notes about layers that need no change: {@link checkLayers}' `notes`. */
export function layerNotes(data: unknown): string[] {
  return checkLayers(data).notes;
}

/**
 * The note a save adds when the saved document has warnings: saved, but fix them.
 *
 * @param count - All warnings, the unlisted ones included
 * @param how - How to save the fix, e.g. "with update_style (baseVersion v2)"
 */
export function warningsNote(count: number, how: string): string {
  return (
    `Saved, but ${count === 1 ? '1 warning is left' : `${count} warnings are left`} ` +
    `(warnings). Apply each one's "fix", ask the user where it says askUser, or make the change its message ` +
    `names, and save again ${how}. ` +
    'If one cannot be fixed, or the user keeps it, say so and leave it: warnings never block a save.'
  );
}

/**
 * The warnings fields of a save result: the list, and the unlisted count only when some
 * were left out.
 */
export function warningFields(checks: LayerChecks): {
  warnings: StyleWarning[];
  warningsTruncated?: number;
} {
  return checks.warningsTruncated > 0
    ? { warnings: checks.warnings, warningsTruncated: checks.warningsTruncated }
    : { warnings: checks.warnings };
}

/** A template's layer checks, kept for STYLE_VALIDATION.TEMPLATE_CHECK_TTL_MS. */
const templateChecks = new Map<string, { checks: LayerChecks; expires: number }>();

/** Empties the template check cache (tests). */
export function clearTemplateCheckCache(): void {
  templateChecks.clear();
}

/**
 * The layer checks of a template, for a style just created from it. Templates cannot be changed
 * through this server, so a check is kept in memory for STYLE_VALIDATION.TEMPLATE_CHECK_TTL_MS
 * instead of reading the template (170-190 KB) at every create. At most
 * STYLE_VALIDATION.TEMPLATE_CHECK_MAX_ENTRIES are kept; a failed read is not kept.
 */
export async function checkTemplate(templateId: string, deps: RequestDeps = {}): Promise<LayerChecks | ErrorResponse> {
  const now = (deps.now ?? Date.now)();
  const cached = templateChecks.get(templateId);
  if (cached && cached.expires > now) return cached.checks;
  const template = await getStyle({ id: templateId, includeData: true }, deps);
  if (isErrorResponse(template)) return template;
  const checks = checkLayers(template.data);
  if (templateChecks.size >= STYLE_VALIDATION.TEMPLATE_CHECK_MAX_ENTRIES) templateChecks.clear();
  templateChecks.set(templateId, { checks, expires: now + STYLE_VALIDATION.TEMPLATE_CHECK_TTL_MS });
  return checks;
}

/** Turns one Ajv error into a problem with a readable message. */
export function toProblem(e: ErrorObject): StyleProblem {
  const path = e.instancePath || '';
  let message = e.message ?? e.keyword;
  if (e.keyword === 'additionalProperties' && typeof e.params?.additionalProperty === 'string') {
    // The name is the document's own; `params` still carries it whole, as data.
    message = `unknown property ${quotedName(e.params.additionalProperty)}`;
  } else if (e.keyword === 'required' && typeof e.params?.missingProperty === 'string') {
    message = `missing required property "${e.params.missingProperty}"`;
  } else if (e.keyword === 'enum' && Array.isArray(e.params?.allowedValues)) {
    message = `must be one of: ${(e.params.allowedValues as unknown[]).map((v) => JSON.stringify(v)).join(', ')}`;
  }
  return { path, keyword: e.keyword, message, params: e.params as Record<string, unknown> };
}

/**
 * Turns Ajv's error list (null when the document is valid) into problems: duplicate
 * (path, keyword, message) triples, which if/then branches produce, are dropped, and
 * required-section errors come first, then by path so related problems sit together.
 */
export function collectProblems(errors: readonly ErrorObject[] | null | undefined): StyleProblem[] {
  const seen = new Set<string>();
  const problems: StyleProblem[] = [];
  for (const e of errors ?? []) {
    const p = toProblem(e);
    const key = `${p.path}|${p.keyword}|${p.message}`;
    if (seen.has(key)) continue;
    seen.add(key);
    problems.push(p);
  }
  return problems.sort(
    (a, b) => Number(b.keyword === 'required') - Number(a.keyword === 'required') || a.path.localeCompare(b.path)
  );
}

/**
 * Validates a style document offline against the bundled engine style schema and
 * returns every problem with its path (the portal returns only the first, without a
 * location).
 *
 * A document with more values than STYLE_VALIDATION.FULL_REPORT_MAX_VALUES gets its first
 * problem only, and a warning that says so: listing every problem of a document that large
 * could keep the server busy for minutes and exhaust its memory.
 *
 * @param nameUnknownKeys - False to count the top-level keys the schema does not know instead
 *   of naming them, for a file that may not be a style at all
 */
export function validateStyleDocument(
  data: unknown,
  maxProblems = 50,
  source: StyleValidationReport['source'] = { kind: 'data' },
  nameUnknownKeys = true
): StyleValidationReport {
  const large = hasMoreValuesThan(data, STYLE_VALIDATION.FULL_REPORT_MAX_VALUES);
  const validate = large ? getFirstProblemValidator() : getValidator();
  const notes: string[] = [];
  let layers: LayerChecks = { notes: [], warnings: [], warningsTruncated: 0 };

  if (typeof data === 'object' && data !== null && !Array.isArray(data)) {
    const unknown = Object.keys(data).filter((key) => !KNOWN_TOP_LEVEL_KEYS.has(key));
    if (nameUnknownKeys) {
      // Named up to a limit: a document can have any number of keys, and each would be a note.
      const max = STYLE_VALIDATION.MAX_UNKNOWN_KEY_NOTES;
      for (const key of unknown.slice(0, max)) {
        notes.push(
          `Top-level key ${quotedName(key)} is not in the published schema. The server accepts it, Studio may drop it.`
        );
      }
      if (unknown.length > max) {
        notes.push(`${unknown.length - max} more top-level key(s) are not in the published schema.`);
      }
    } else if (unknown.length > 0) {
      notes.push(
        `${unknown.length} top-level key(s) are not in the published schema. They are not named, because the ` +
          'file has none of the sections of a style.'
      );
    }
    if ('metadata' in data) {
      notes.push(
        'Top-level "metadata" is written by Studio and accepted by the server but is not in the published schema.'
      );
    }
    // Layers exist only under map_schemes_section, a style section, so naming them never
    // quotes a file that is not a style (nameUnknownKeys is false only for such a file).
    layers = checkLayers(data);
    notes.push(...layers.notes);
  }

  validate(data);
  const problems = collectProblems(validate.errors);
  if (large && problems.length > 0) {
    notes.push(
      `The document has more than ${STYLE_VALIDATION.FULL_REPORT_MAX_VALUES} values, so only its first problem is ` +
        'listed. Fix it and validate again to see the next one.'
    );
  }

  return {
    valid: problems.length === 0,
    schemaId: STYLE_SCHEMA_ID,
    problems: problems.slice(0, maxProblems),
    truncated: Math.max(0, problems.length - maxProblems),
    notes,
    warnings: layers.warnings,
    warningsTruncated: layers.warningsTruncated,
    checksNotInSchema: CHECKS_NOT_IN_SCHEMA,
    source,
  };
}

/**
 * Resolves the document named by the validate_style input (inline, file or portal id)
 * and validates it.
 */
export async function validateStyle(
  params: ValidateStyleParameters,
  deps: RequestDeps = {}
): Promise<StyleValidationReport | ErrorResponse> {
  if (params.data !== undefined) {
    return validateStyleDocument(params.data, params.maxProblems, { kind: 'data' });
  }
  if (params.path !== undefined) {
    const file = await readStyleFile(params.path);
    if (isErrorResponse(file)) return file;
    // The report names the top-level keys the schema does not know. For a JSON file that is
    // not a style at all that would be a list of the file's keys, so they are only counted:
    // the report is otherwise the one the same document gets as `data`.
    return validateStyleDocument(
      file.doc,
      params.maxProblems,
      { kind: 'path', ref: file.abs },
      hasStyleSection(file.doc)
    );
  }
  const style = await getStyle({ id: params.id!, includeData: true }, deps);
  if (isErrorResponse(style)) return style;
  return validateStyleDocument(style.data, params.maxProblems, { kind: 'id', ref: params.id });
}

/** Where the style format is explained, for tool descriptions: the tool, then the resources and the website. */
export const STYLE_FORMAT_REFERENCE =
  `get_style_reference: the essentials with no arguments (resource ${STYLE_DOCS.ESSENTIALS_RESOURCE_URI}), the ` +
  `full format with page "style-file-format" (${STYLE_SCHEMA.REFERENCE_URL})`;
