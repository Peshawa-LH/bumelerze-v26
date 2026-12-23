// The reserve copy of the regional list (migration 0097): one public file,
// `public-lists/region.json`, which a phone reads only when an agency refuses
// or does not answer it. Built by the database from the agency records this
// function keeps anyway, so no agency is asked anything extra. Best effort:
// a problem here is logged by the caller and never fails the run; the
// watchdog `ops_check_reserve_list()` warns after an hour without a file.

export const RESERVE_BUCKET = "public-lists";
export const RESERVE_PATH = "region.json";

/** The two things needed from the outside, so Jest can stand in for them. */
export interface ReserveStore {
  /** The list as JSON, or null while the file is still good. */
  build(): Promise<{ builtAt: number } | null>;
  upload(body: string): Promise<void>;
  markWritten(builtAt: number): Promise<void>;
}

/** Writes the file when it is due; true when it was written. The mark comes
 * after the upload, so a failed upload is tried again on the next run. */
export async function writeReserveList(store: ReserveStore): Promise<boolean> {
  const list = await store.build();
  if (list === null) {
    return false;
  }
  await store.upload(JSON.stringify(list));
  await store.markWritten(list.builtAt);
  return true;
}
