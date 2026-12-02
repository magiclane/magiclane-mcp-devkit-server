/**
 * SPDX-FileCopyrightText: 2026 Magic Lane International B.V. <info@magiclane.com>
 * SPDX-License-Identifier: Apache-2.0
 */

import { extname } from 'node:path';
import { z } from 'zod';
import { DOWNLOAD_DEFAULTS, HOME_SHORTHAND_NOTE, RELATIVE_PATH_BASE } from '../../config/constants.js';
import { StyleIdSchema } from './style-parameters.js';

/** `format` of download_style: the style JSON, or the .style file the SDK loads. */
export const DownloadFormatSchema = z.enum(['json', 'proto']);

const fields = {
  id: StyleIdSchema,
  format: DownloadFormatSchema.default(DOWNLOAD_DEFAULTS.FORMAT).describe(
    '"json": the style JSON file (identical to get_style data). "proto": the .style file the Magic Lane SDK ' +
      'loads; the portal builds it on request in about a second, and when it cannot, the error says why.'
  ),
};

/** The file extension a download of each format is written under. */
const DOWNLOAD_EXTENSIONS = { json: '.json', proto: '.style' } as const;

/**
 * Input of `download_style` on a server that runs on the user's machine.
 *
 * The path must end in the format's extension. The content of a style is the model's to choose
 * (the portal keeps unknown keys and layer names as sent), so without this rule a misled model
 * could save a style holding a command and download it as a script, or over a shell start-up
 * file such as `.bashrc`.
 */
export const DownloadStyleParametersSchema = z
  .object({
    ...fields,
    path: z
      .string()
      .min(1)
      .optional()
      .describe(
        `File path to write the download to, absolute or relative to ${RELATIVE_PATH_BASE}, ending in ".json" for ` +
          '"json" and in ".style" for "proto". Recommended for "proto"; without a path a binary is returned ' +
          'base64-encoded only when it is small. The file is new: an existing one is replaced only with ' +
          'overwrite: true. A network path is refused, and so are a name other programs run commands from (such ' +
          'as package.json or kernel.json), any folder or file that starts with a dot, the folders where programs ' +
          'keep their settings (~/Library on macOS, AppData and ProgramData on Windows), and a name holding a ' +
          `character that shows as nothing. ${HOME_SHORTHAND_NOTE}`
      ),
    overwrite: z
      .boolean()
      .optional()
      .describe(
        'Replace the file at path if it exists. Default false: an existing file is refused. Set it only when the ' +
          'user wants that file replaced, for example to download again a style file you downloaded before.'
      ),
  })
  .refine((v) => v.path === undefined || extname(v.path).toLowerCase() === DOWNLOAD_EXTENSIONS[v.format], {
    message:
      'path must end in ".json" for format "json" and in ".style" for format "proto": download_style writes ' +
      'style files only.',
    path: ['path'],
  });

/**
 * Input of `download_style` over HTTP, where a path would name a file on the server: no `path`,
 * the download always comes back in the result.
 */
export const DownloadStyleRemoteParametersSchema = z.object(fields);

export type DownloadStyleParameters = z.infer<typeof DownloadStyleParametersSchema>;
