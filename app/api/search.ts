import type { Sql } from "./database";
import type { SearchInput, SearchPage } from "@life/contracts";
const sources = {
  tasks:
    "SELECT id,title,coalesce(details,'') AS body,day::text FROM tasks WHERE owner_id=$1",
  journal:
    "SELECT id,coalesce(title,'') AS title,body,day::text FROM journal_entries WHERE owner_id=$1",
  inbox:
    "SELECT id,'' AS title,body,NULL::text AS day FROM inbox_items WHERE owner_id=$1 AND target_id IS NULL AND NOT archived",
};
// C locale does not fold Russian capitals.
const upper = "ABCDEFGHIJKLMNOPQRSTUVWXYZАБВГДЕЁЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯ";
export async function search(
  tx: Sql,
  owner: string,
  { section, query, limit, offset }: SearchInput,
): Promise<SearchPage> {
  const { rows } = await tx.query<SearchPage["items"][number]>(
    `WITH source AS (${sources[section]}), hits AS (
 SELECT *,strpos(translate(body,$3,$4),$2) AS pos FROM source
) SELECT id,title,day,substring(body from greatest(1,pos-32) for 210) AS excerpt
 FROM hits WHERE pos>0 OR strpos(translate(title,$3,$4),$2)>0
 ORDER BY day DESC NULLS LAST,id LIMIT $5 OFFSET $6`,
    [
      owner,
      query.replace(/[A-ZА-ЯЁ]/g, (c) => c.toLowerCase()),
      upper,
      upper.toLowerCase(),
      limit + 1,
      offset,
    ],
  );
  return { items: rows.slice(0, limit), more: rows.length > limit };
}
