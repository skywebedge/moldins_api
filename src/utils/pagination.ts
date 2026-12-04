import { ParsedQs } from 'qs';

export interface PaginationParams {
  page: number;
  limit: number;
  skip: number;
  search: string;
}

export function parsePagination(
  query: ParsedQs,
  defaultLimit = 20,
  maxLimit = 500
): PaginationParams {
  const rawPage = Number(query.page);
  const rawLimit = Number(query.limit);
  const page = Number.isFinite(rawPage) && rawPage >= 1 ? Math.floor(rawPage) : 1;
  const limit =
    Number.isFinite(rawLimit) && rawLimit >= 1
      ? Math.min(Math.floor(rawLimit), maxLimit)
      : defaultLimit;
  const search = typeof query.search === 'string' ? query.search.trim() : '';

  return {
    page,
    limit,
    skip: (page - 1) * limit,
    search,
  };
}

export function buildPaginationMeta(page: number, limit: number, total: number) {
  return {
    page,
    limit,
    total,
    totalPages: Math.max(1, Math.ceil(total / limit)),
  };
}
