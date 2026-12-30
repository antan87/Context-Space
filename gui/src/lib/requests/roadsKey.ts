/** The query of the roads, apart from its requests so the live feed can ask for it again without loading them. */
export const roadsKey = (workspace: string | null) => ['roads', workspace] as const;
