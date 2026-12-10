/**
 * When the prepare command is due in a folder (`PreparedStore`): the dev preview's shared
 * engine in `@codeden/providers`, which the runner uses for previews in a sandbox too.
 */
export {
  type FolderSnapshot,
  PreparedStore,
  prepareDigest,
  snapshotFolder,
} from "@codeden/providers";
