import NextLink from "next/link";
import type { ComponentProps } from "react";

// nirium.xyz serves this app through a rewrite, and prefetch requests answer 404 there. The links work
// without prefetching, so it is off for all of them.
export default function Link(props: ComponentProps<typeof NextLink>) {
  return <NextLink prefetch={false} {...props} />;
}
