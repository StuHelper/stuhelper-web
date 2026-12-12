export function communityByline(author: { anonymous: boolean; display_name: string } | undefined, anonymous: string) {
  const name = author?.anonymous === false ? author.display_name : undefined
  return { name: name || anonymous, signed: !!name }
}
