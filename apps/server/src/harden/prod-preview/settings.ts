import { join } from "node:path";
import { ProdPreviewSettings } from "@codeden/contracts";
import { readJsonFile, writeJsonFile } from "../../json-file";

/** The file in the app's home that holds Prod preview's one setting. */
export const PROD_PREVIEW_SETTINGS_FILE = "harden-prod-preview.json";

const DEFAULTS: ProdPreviewSettings = { credentialsOption: false };

/**
 * `<home>/harden-prod-preview.json`: whether the credentials option is offered at all. Off until a
 * person switches it on in Settings › Dev previews on this computer; a file that can't be read
 * counts as off. Inside the app's home, so agents are kept from it by the same guard as the
 * app's other files.
 */
export class ProdPreviewSettingsStore {
  readonly file: string;

  constructor(home: string) {
    this.file = join(home, PROD_PREVIEW_SETTINGS_FILE);
  }

  get(): ProdPreviewSettings {
    const parsed = ProdPreviewSettings.safeParse(readJsonFile(this.file));
    return parsed.success ? parsed.data : DEFAULTS;
  }

  set(next: ProdPreviewSettings): ProdPreviewSettings {
    const value = ProdPreviewSettings.parse(next);
    writeJsonFile(this.file, value, 0o600);
    return value;
  }
}
