import type { DraftCursor, StoryboardProject } from './stageWorks'

export function createStoryboard(): StoryboardProject

export function mountStoryboard(
    root: ShadowRoot,
    options: {
        draft: StoryboardProject
        ownerId?: string
        cursor?: DraftCursor
        publishedCount: number
        readOnly?: boolean
        initialNotice?: string
        persist?: (
            project: StoryboardProject,
            cursor: DraftCursor,
            cover: string,
            publish: boolean,
        ) => Promise<void>
    },
): () => void
