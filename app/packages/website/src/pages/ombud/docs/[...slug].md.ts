import type { APIRoute } from "astro";
import { getCollection } from "astro:content";
import { markdownHeaders } from "../../../lib/content-negotiation";
import { renderDocMarkdown } from "../../../lib/markdown/docs";

export const prerender = true;

export async function getStaticPaths() {
  const entries = await getCollection("ombudDocs");
  return entries.map((entry) => ({ params: { slug: entry.id }, props: { entry } }));
}

export const GET: APIRoute = ({ props }) =>
  new Response(renderDocMarkdown(props["entry"]), {
    status: 200,
    headers: markdownHeaders(),
  });
