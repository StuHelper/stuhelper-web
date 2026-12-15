import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex } from '@noble/hashes/utils.js'
import {
  CommunityClient,
  communityMediaUrl,
  type BoyaMaterialInput,
  type BoyaQrAttachment,
} from '@stuhelper/sdk/community'
import {
  uploadImageBytes,
  UploadMediaSession,
  type UploadImageBytesOptions,
  type UploadMediaKeys,
} from '@stuhelper/sdk/domains/media'
import type { components, operations } from '@stuhelper/sdk/generated/community'
import type { HttpClient } from '@stuhelper/sdk/transport'
import { ApiError, normalizeCode } from '../../shared/api/errors'
import { useSdk } from '../../shared/session'

export { UploadMediaSession, type UploadImageBytesOptions, type UploadMediaKeys }

type Schemas = components['schemas']
export type Zone = Schemas['Zone']
export type Channel = Schemas['Channel']
export type ContentState = Schemas['State']
export type MutualAidStatus = Schemas['MutualAidStatus']
export type LinkedTargetKind = Schemas['LinkedTargetKind']
export type LinkedTarget = Schemas['LinkedTarget']
export type MutualAid = Schemas['MutualAid']
export type MutualAidInput = Schemas['MutualAidInput']
export type Author = Schemas['Author']
export type Post = Schemas['Post']
export type PostPage = Schemas['PostPage']
export type CreatePost = Schemas['CreatePost']
export type UpdatePost = Schemas['UpdatePost']
export type Comment = Schemas['Comment']
export type CommentPage = Schemas['CommentPage']
export type CreateComment = Schemas['CreateComment']
export type ReportInput = Schemas['ReportInput']
export type ReportReceipt = Schemas['ReportReceipt']
export type ContentReceipt = Schemas['ContentReceipt']
export type ReactionReceipt = Schemas['ReactionReceipt']
export type BoyaCourse = Schemas['BoyaCourse']
export type BoyaCoursePage = Schemas['BoyaCoursePage']
export type BoyaMaterial = Schemas['BoyaMaterial']
export type BoyaMaterialPage = Schemas['BoyaMaterialPage']
export type CreateBoyaMaterial = BoyaMaterialInput
export type BoyaAttendanceMethod = Schemas['BoyaAttendanceMethod']
export type BoyaAttendanceStage = Schemas['BoyaAttendanceStage']
export type BoyaAttendanceTag = Schemas['BoyaAttendanceTag']
export type BoyaDefaultSignType = Schemas['BoyaDefaultSignType']
export type BoyaSelectType = Schemas['BoyaSelectType']
export type { BoyaQrAttachment }
export type BoyaQrDecodeResult = Schemas['BoyaQrDecodeResult']

type QueryOf<Op extends keyof operations> = Omit<NonNullable<operations[Op]['parameters']['query']>, 'school_id'>
export type ListPostsQuery = QueryOf<'listPosts'>
export type ListCommentsQuery = QueryOf<'listComments'>
export type ListBoyaCoursesQuery = QueryOf<'listBoyaCourses'>
export type ListBoyaMaterialsQuery = QueryOf<'listBoyaMaterials'>

export const squareChannels = ['course', 'resource', 'campus', 'market', 'team'] as const
export const mutualAidChannels = ['boya'] as const
export const mutualAidStatuses: readonly MutualAidStatus[] = ['open', 'in_progress', 'completed', 'closed']
export const communityPostPurpose = 'community_post_image'
export const boyaMaterialPurpose = 'boya_material_image'
export const allowedCommunityImageTypes = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'] as const

export function mediaReferenceUrl(refId: string) {
  return communityMediaUrl(refId)
}

export async function uploadCommunityImage(
  http: HttpClient,
  file: File,
  purpose: typeof communityPostPurpose | typeof boyaMaterialPurpose,
  { keysForDigest, ...options }: UploadImageBytesOptions & { keysForDigest?: (digest: string) => UploadMediaKeys } = {},
): Promise<string> {
  if (!allowedCommunityImageTypes.includes(file.type as (typeof allowedCommunityImageTypes)[number]) || file.size <= 0) {
    throw new ApiError(normalizeCode('media_type_not_allowed'))
  }
  if (options.signal?.aborted) throw new ApiError('cancelled')
  const bytes = new Uint8Array(await file.arrayBuffer())
  if (options.signal?.aborted) throw new ApiError('cancelled')
  const digest = bytesToHex(sha256(bytes))
  return uploadImageBytes(
    http,
    {
      purpose,
      filename: file.name,
      content_type: file.type || 'application/octet-stream',
      sha256: digest,
    },
    bytes,
    keysForDigest ? { ...options, ...keysForDigest(digest) } : options,
  )
}

export class CommunityApi {
  private readonly clients = new Map<string, CommunityClient>()

  constructor(private readonly http: HttpClient) {}

  private client(schoolId: string) {
    let instance = this.clients.get(schoolId)
    if (!instance) {
      instance = new CommunityClient(this.http, schoolId)
      this.clients.set(schoolId, instance)
    }
    return instance
  }

  async listPosts(schoolId: string, query: ListPostsQuery = {}, signal?: AbortSignal) {
    const page = await this.client(schoolId).listPosts(query, signal)
    return { items: page.items, next: page.next_cursor ?? '' }
  }

  getPost(schoolId: string, id: string, signal?: AbortSignal) {
    return this.client(schoolId).getPost(id, signal)
  }

  createPost(schoolId: string, body: CreatePost, key: string, signal?: AbortSignal) {
    return this.client(schoolId).createPost(body, key, signal)
  }

  updatePost(schoolId: string, id: string, body: UpdatePost, key: string, signal?: AbortSignal) {
    return this.client(schoolId).updatePost(id, body, key, signal)
  }

  deletePost(schoolId: string, id: string, revision: number, key: string, signal?: AbortSignal) {
    return this.client(schoolId).deletePost(id, revision, key, signal)
  }

  setLike(schoolId: string, id: string, active: boolean, key: string, signal?: AbortSignal) {
    return this.client(schoolId).setLike(id, active, key, signal)
  }

  setCollect(schoolId: string, id: string, active: boolean, key: string, signal?: AbortSignal) {
    return this.client(schoolId).setCollect(id, active, key, signal)
  }

  async listComments(schoolId: string, id: string, query: ListCommentsQuery = {}, signal?: AbortSignal) {
    const page = await this.client(schoolId).listComments(id, query, signal)
    return { items: page.items, next: page.next_cursor ?? '' }
  }

  createComment(schoolId: string, id: string, body: CreateComment, key: string, signal?: AbortSignal) {
    return this.client(schoolId).createComment(id, body, key, signal)
  }

  deleteComment(schoolId: string, id: string, revision: number, key: string, signal?: AbortSignal) {
    return this.client(schoolId).deleteComment(id, revision, key, signal)
  }

  reportPost(schoolId: string, id: string, body: ReportInput, key: string, signal?: AbortSignal) {
    return this.client(schoolId).reportPost(id, body, key, signal)
  }

  reportComment(schoolId: string, id: string, body: ReportInput, key: string, signal?: AbortSignal) {
    return this.client(schoolId).reportComment(id, body, key, signal)
  }

  async listBoyaCourses(schoolId: string, query: ListBoyaCoursesQuery = {}, signal?: AbortSignal) {
    const page = await this.client(schoolId).listBoyaCourses(query, signal)
    return { items: page.items, next: page.next_cursor ?? '' }
  }

  getBoyaCourse(schoolId: string, id: string, signal?: AbortSignal) {
    return this.client(schoolId).getBoyaCourse(id, signal)
  }

  async listBoyaMaterials(schoolId: string, id: string, query: ListBoyaMaterialsQuery = {}, signal?: AbortSignal) {
    const page = await this.client(schoolId).listBoyaMaterials(id, query, signal)
    return { items: page.items, next: page.next_cursor ?? '' }
  }

  createBoyaMaterial(schoolId: string, id: string, body: CreateBoyaMaterial, key: string, signal?: AbortSignal) {
    return this.client(schoolId).createBoyaMaterial(id, body, key, signal)
  }

  async decodeBoyaQrCode(schoolId: string, image: Blob, signal?: AbortSignal) {
    if (signal?.aborted) throw new ApiError('cancelled')
    const bytes = new Uint8Array(await image.arrayBuffer())
    if (signal?.aborted) throw new ApiError('cancelled')
    return this.client(schoolId).decodeBoyaQrCode(bytes, image.type || 'application/octet-stream', signal)
  }

  deleteBoyaMaterial(schoolId: string, id: string, revision: number, key: string, signal?: AbortSignal) {
    return this.client(schoolId).deleteBoyaMaterial(id, revision, key, signal)
  }

  reportBoyaMaterial(schoolId: string, id: string, body: ReportInput, key: string, signal?: AbortSignal) {
    return this.client(schoolId).reportBoyaMaterial(id, body, key, signal)
  }
}

export function useCommunityApi() {
  return new CommunityApi(useSdk().http)
}
