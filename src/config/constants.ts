/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Styles Access API
 *
 * Routes are relative to `BASE_URL`, the only host setting. It is a build-time constant,
 * to point the server at another host, change it here and rebuild. The wire types are in
 * types/styles.ts; change them first when the portal changes, then these constants.
 */
export const STYLES_API = {
  BASE_URL: 'https://developer.magiclane.com/apib/external/v1',
  KEY_PREFIX: 'mlsk_',
  KEY_LENGTH: 48,
  ROUTES: {
    LIST: '/styles',
    CREATE: '/styles',
    /** Must be matched before `/styles/{id}`. */
    TEMPLATES: '/styles/templates',
    BY_ID: (id: string): string => `/styles/${encodeURIComponent(id)}`,
    DOWNLOAD: (id: string): string => `/styles/${encodeURIComponent(id)}/download`,
  },
} as const;

/**
 * Projects and API keys of the External API v1 (wire types in types/projects.ts).
 *
 * Same host and secret key as the styles routes: paths are relative to
 * `STYLES_API.BASE_URL`. Each module has its own `services/<module>.ts`,
 * `schemas/<module>/<module>-parameters.ts` and one `tools/<verb>-<noun>-tool.ts` per route,
 * registered in `tools/index.ts`.
 */
export const PORTAL_API = {
  ROUTES: {
    PROJECTS: '/projects',
    PROJECT: (id: string): string => `/projects/${encodeURIComponent(id)}`,
    API_KEYS: (projectId: string): string => `/projects/${encodeURIComponent(projectId)}/keys`,
    API_KEY: (projectId: string, keyId: string): string =>
      `/projects/${encodeURIComponent(projectId)}/keys/${encodeURIComponent(keyId)}`,
  },
} as const;

/** Project write limits (the developer portal's rules, External API v1 reference). */
export const PROJECT_LIMITS = {
  NAME: { MIN: 6, MAX: 64 },
  DESCRIPTION: { MAX: 1000 },
  ORIGINS: { MAX_ITEMS: 100 },
} as const;

/** API key write limits (External API v1 reference). */
export const API_KEY_LIMITS = {
  NAME: { MIN: 6, MAX: 64 },
  /**
   * The most active API keys a project can have; disabled keys do not count, so disabling one in
   * the developer portal frees a place. The portal answers a create beyond it with
   * `api_key_not_created`, as it does when its key service fails, so the number is only said in
   * messages and descriptions: no create is refused here for it.
   */
  MAX_PER_PROJECT: 2,
  /** Furthest expiry the portal accepts. */
  MAX_EXPIRY_YEARS: 10,
  /**
   * A key created without an expiry expires 6 months later (External API v1), which is at
   * least 181 days; one day is left for clocks that differ. A key found after a lost create
   * answer whose expiry is sooner than this was made earlier, by someone else.
   */
  DEFAULT_EXPIRY_MIN_DAYS: 180,
  /** How much of a key is shown when it is masked. */
  MASK_VISIBLE_CHARS: 4,
} as const;

/**
 * Offline Maps API (Cloud REST APIs, docs/guides/maps-3dscene/offline-maps-api on the developer
 * site): the catalog of downloadable offline maps and the map files themselves.
 *
 * Another host and other credentials than the portal routes above: an application's API token
 * and its secret, MAGICLANE_OFFLINE_MAPS_API_KEY and MAGICLANE_OFFLINE_MAPS_SECRET. The secret key is not sent here.
 */
export const OFFLINE_MAPS_API = {
  BASE_URL: 'https://api.magiclane.net/api/v1',
  ROUTES: {
    VERSIONS: '/offline_maps/versions',
    FILE_LIST: '/offline_maps/file_list',
    DOWNLOAD: '/offline_maps/download',
  },
  DOCS_URL: 'https://developer.magiclane.com/docs/cloud-rest-api/guides/maps-3dscene/offline-maps-api/',
  /** How long a catalog (file_list) is kept in memory, so a download right after a listing does not refetch it. */
  CATALOG_CACHE_MS: 10 * 60 * 1000,
  /**
   * Most catalogs kept at once; at the limit the cache is emptied. Each capability, map version
   * and catalog asked for is one, and a session reads a few: the limit only bounds the memory
   * that many different requests could take.
   */
  CATALOG_CACHE_MAX_ENTRIES: 20,
  /** A download that receives no bytes for this long is stopped; the partial file is kept for resuming. */
  DOWNLOAD_IDLE_TIMEOUT_MS: 60_000,
  /** Least time between two progress notifications of a download. */
  PROGRESS_INTERVAL_MS: 2_000,
  /** Suffix of the partial file a download writes before it is verified and moved into place. */
  PARTIAL_SUFFIX: '.part',
  /**
   * Added to the partial file's name: the small JSON file that says which catalog file the
   * partial file holds, so that only a download of that same file continues it.
   */
  PARTIAL_INFO_SUFFIX: '.json',
  /** The info file is far smaller than this; a larger file under its name is not this tool's. */
  PARTIAL_INFO_MAX_BYTES: 4096,
  LIST: { LIMIT: 50, MAX_LIMIT: 500 },
} as const;

/**
 * HTTP configuration for outgoing portal requests.
 *
 * Retry rules: reads and PUT/PATCH (with baseVersion) get one automatic retry on 500 / non-JSON / network
 * errors; POST is never retried automatically; 429 is retried once after
 * `details.retryAfter` seconds when that wait is short enough to sit inside a tool
 * call.
 */
export const HTTP_CONFIG = {
  DEFAULT_TIMEOUT_SECONDS: 30,
  USER_AGENT: 'magiclane-mcp-devkit',
  RETRY: {
    MAX_AUTOMATIC_RETRIES: 1,
    BACKOFF_MS: 750,
    /** Longest `retryAfter` the client waits out inside a single tool call. */
    MAX_RETRY_AFTER_WAIT_S: 45,
  },
  /**
   * The time one request to an API may take in all: the local pacing wait, every attempt and
   * the waits between them. MCP clients give up on a tool call after 60 seconds by default and
   * report a failure while the server carries on, so a request that cannot finish inside this
   * budget is answered as failed instead: no retry is started, and no 429 wait begun, that the
   * budget cannot hold.
   */
  CALL_BUDGET_MS: 50_000,
  /** The least time a retry is worth starting with; with less of the budget left, there is none. */
  MIN_ATTEMPT_MS: 5_000,
  /**
   * The part of a call's time a write keeps free for each read that settles its outcome: when
   * the answer to a save is lost, the style is read back; when the answer to a create is lost,
   * the list is read (and for an API key, the key too). Those reads have to answer within the
   * same call, so the write's attempts end this much earlier for each of them.
   */
  SETTLE_RESERVE_MS: 10_000,
  REQUEST_ID_PREFIX: 'devkit',
} as const;

/**
 * Local rate pacing.
 *
 * The portal allows 120 reads and 30 writes per minute per account across all its
 * keys and sends no remaining-count header. Several processes may share the account,
 * so this process paces itself below the limit and leaves headroom.
 */
export const RATE_LIMITS = {
  WINDOW_MS: 60_000,
  READS_PER_WINDOW: 100,
  WRITES_PER_WINDOW: 25,
  /** Longest local wait before giving up and returning a rate-limit error. */
  MAX_LOCAL_WAIT_MS: 20_000,
} as const;

/**
 * Write limits on style details: the developer portal's rules.
 *
 * The tool input schemas check them first, so the model gets a tool validation error
 * instead of a round-trip, and the limits hold whatever the portal checks.
 */
export const STYLE_LIMITS = {
  NAME: { MIN: 1, MAX: 100 },
  DESCRIPTION: { MAX: 1000 },
  TAGS: { MAX_ITEMS: 20, ITEM_MIN: 1, ITEM_MAX: 16 },
  PURPOSES: [
    'browse',
    'navigation-car',
    'navigation-truck',
    'navigation-bike',
    'navigation-pedestrian',
    'satellite',
    'elevation',
  ],
  RESOLUTIONS: ['high_res', 'low_res'],
  /**
   * Body limit of the two requests that carry a style, POST /styles and PUT /styles/{id}.
   * Every other write is limited to 64 KiB; the portal names the limit in `details.maxBytes`.
   */
  MAX_BODY_BYTES: 41_943_040,
  REQUIRED_SECTIONS: ['sources_list', 'map_schemes_section', 'icons_section'],
  OPTIONAL_SECTIONS: ['fonts_section', 'map_schemes_list_section', 'metadata'],
} as const;

/**
 * Offline validation (services/style-validation.ts).
 *
 * Listing every problem costs time that grows with the square of the number of problems, and
 * memory for each of them, so the full report is kept for documents of a bounded size and a
 * larger one gets its first problem only. The size is counted in JSON values (every object,
 * array, string, number, boolean and null), not in bytes: a font or an image is one long
 * string, so a style that carries its own font is large in bytes and no larger in values. A
 * style made in Studio has about 10,000 values; a document at the limit, wrong in every
 * value, takes about half a second.
 */
export const STYLE_VALIDATION = {
  FULL_REPORT_MAX_VALUES: 50_000,
  /**
   * Most layer entries listed in each of a validation's lists: notes (paint Studio does not offer
   * for the layer's type), whose rest is counted in one more note, and warnings (empty filters and
   * the broken rules checkLayers looks for), whose rest is counted in warningsTruncated.
   */
  MAX_LAYER_WARNINGS: 20,
  /** Most top-level keys the schema does not know named in a validation's notes; the rest are counted. */
  MAX_UNKNOWN_KEY_NOTES: 20,
  /** Longest name from a style (a key, a layer COMMENT or type, a condition) quoted in a note, warning or problem, in characters. */
  MAX_QUOTED_NAME: 60,
  /**
   * How long create_style keeps a template's layer check in memory, so a create from a
   * template does not read the template (170-190 KB) every time.
   */
  TEMPLATE_CHECK_TTL_MS: 60 * 60 * 1000,
  /** Most template checks kept; at the limit the cache is emptied (there are about 40 templates). */
  TEMPLATE_CHECK_MAX_ENTRIES: 100,
} as const;

/**
 * Regular expressions for the "no control characters" and "no commas" rules.
 *
 * These end up as `pattern` in the tools' JSON Schemas, which every MCP client
 * forwards to its model provider. Keep them to syntax all regex engines share: no
 * Unicode property escapes (`\p{Cc}`), no `u` flag, no lookbehind. OpenAI (and so
 * GitHub Copilot) rejects the whole tool list over a single unsupported pattern.
 * The ranges below are exactly Unicode category Cc (U+0000-U+001F, U+007F-U+009F).
 */
// Matching control characters is the point of the two NO_* patterns.
/* eslint-disable no-control-regex */
export const STYLE_PATTERNS = {
  /** Offline maps keys: letters, digits and -._~ only (External API v1 project limits). */
  OFFLINE_MAPS_KEY: /^[A-Za-z0-9._~-]+$/,
  /**
   * API key ids: letters, digits, - and _. The portal's ids are UUIDs; the rule is wider, but it
   * leaves out `.`, `..` and `/`, which would change the request's path (`/keys/..` becomes
   * `/projects/{id}/`, the project's own path).
   */
  API_KEY_ID: /^[A-Za-z0-9_-]+$/,
  NO_CONTROL_CHARS: /^[^\x00-\x1F\x7F-\x9F]*$/,
  NO_COMMA_OR_CONTROL: /^[^,\x00-\x1F\x7F-\x9F]*$/,
} as const;
/* eslint-enable no-control-regex */

/** Defaults of the list / download tools. */
export const LIST_DEFAULTS = {
  LIMIT: 50,
  MAX_LIMIT: 500,
} as const;

/** Defaults and limits of download_style. */
export const DOWNLOAD_DEFAULTS = {
  FORMAT: 'json',
  /** Largest .style file returned inline (base64) when no path is given. */
  INLINE_PROTO_MAX_BYTES: 2 * 1024 * 1024,
} as const;

/** Error message formatting. */
export const ERROR_CONFIG = {
  MAX_DETAILS_LENGTH: 2000,
  TRUNCATION_SUFFIX: '...',
} as const;

/** Published schema and reference for the style document. */
export const STYLE_SCHEMA = {
  URL: 'https://developer.magiclane.com/docs/schemas/engine-style.schema.json',
  REFERENCE_URL: 'https://developer.magiclane.com/docs/guides/map-studio/reference/style-file-format/',
  RESOURCE_URI: 'magiclane://schemas/engine-style',
  TEMPLATES_RESOURCE_URI: 'magiclane://studio/templates',
} as const;

/**
 * Magic Lane Studio reference served by get_style_reference and as MCP resources at
 * RESOURCE_URI_PREFIX + slug. ESSENTIALS is built in (resources/style-essentials.ts); the
 * PAGES are downloaded from the website (SITE_URL + REFERENCE_PATH + `/<slug>.md`) when read
 * and kept in memory for CACHE_TTL_MS, so docs edits reach agents without a release.
 */
export const STYLE_DOCS = {
  SITE_URL: 'https://developer.magiclane.com',
  REFERENCE_PATH: '/docs/guides/map-studio/reference',
  CACHE_TTL_MS: 60 * 60 * 1000,
  /**
   * How long an older copy is served after a download that failed, before the next try: while
   * the site hangs, each try costs a whole timeout before the older copy is returned.
   */
  RETRY_AFTER_FAILURE_MS: 5 * 60 * 1000,
  /** The built-in short page, and get_style_reference's default. */
  ESSENTIALS: 'style-essentials',
  ESSENTIALS_RESOURCE_URI: 'magiclane://docs/style-essentials',
  /** The website page slugs, in the order the docs list them. */
  PAGES: ['style-file-format', 'map-data-sources', 'layer-types-reference'],
  /**
   * The most bytes a reference page download may have. The longest page is about 170 KB, so this
   * is far above any of them; it only keeps a site that sends without end from filling memory.
   */
  MAX_PAGE_BYTES: 2 * 1024 * 1024,
  /** get_style_reference returns a longer page as its introduction and outline unless a section is asked for. */
  MAX_WHOLE_PAGE_CHARS: 60_000,
  RESOURCE_URI_PREFIX: 'magiclane://docs/',
  FORMAT_RESOURCE_URI: 'magiclane://docs/style-file-format',
  /** The format page's path for read_doc on the Magic Lane MCP Docs Server (https://developer.magiclane.com/docs-mcp). */
  FORMAT_DOCS_SERVER_PATH: '/docs/guides/map-studio/reference/style-file-format.md',
} as const;

/**
 * What a relative path in a tool call is taken from, for the descriptions of the path inputs:
 * utils/local-paths.ts resolves it against MAGICLANE_FILES_DIR when that is set. One phrase, so
 * every path input says the same.
 */
export const RELATIVE_PATH_BASE =
  "the folder MAGICLANE_FILES_DIR names when the server has one, otherwise the server's working directory";

/**
 * What the descriptions of the path inputs say of `~`: utils/local-paths.ts refuses a path whose
 * first folder is `~` or `~user`, which would otherwise land in a new folder named so. One
 * sentence, so every path input says the same.
 */
export const HOME_SHORTHAND_NOTE = 'A path that starts with ~/ or ~user/ is refused: ~ is not read as a home folder.';

/** Where the user creates a secret key (developer portal, CLI & Access). */
export const KEY_HELP_URL = 'https://developer.magiclane.com/api/dashboard';

/** Where the things this API cannot do are done. */
export const STUDIO_URL = 'https://developer.magiclane.com/studio';
