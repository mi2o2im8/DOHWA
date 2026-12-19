import type { DraftCursor, StoryboardProject } from './stageWorks'
import type { StageReadingCheckpoint } from './stageReading'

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
        reading?: StageReadingCheckpoint
        onReadProgress?: (checkpoint: StageReadingCheckpoint) => void
        persist?: (
            project: StoryboardProject,
            cursor: DraftCursor,
            cover: string,
            publish: boolean,
        ) => Promise<void>
    },
): () => void
