import type { ChannelClient, ContentEntry } from "@ominity/api-typescript/channel";

export interface ListAllCmsContentEntriesInput {
  /** The content type (`blog_posts`). */
  readonly slug: string;
  readonly pageSize?: number;
  readonly maxPages?: number;
}

/** Loads every entry of a content type, page by page, with a bound on the number of pages. */
export async function listAllCmsContentEntries<TFields extends Record<string, unknown> = Record<string, unknown>>(
  client: ChannelClient,
  input: ListAllCmsContentEntriesInput,
): Promise<ReadonlyArray<ContentEntry<TFields>>> {
  const items: ContentEntry<TFields>[] = [];
  const pageSize = Math.min(input.pageSize ?? 100, 100);
  const maxPages = input.maxPages ?? 20;

  for (let page = 1; page <= maxPages; page += 1) {
    const response = await client.cms.content.list<TFields>(input.slug, { page, limit: pageSize });
    items.push(...response.items);
    if (!response.hasNextPage() || response.items.length === 0) {
      break;
    }
  }

  return items;
}
