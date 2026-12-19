export const artistFilters = {
    field: { label: '분야', options: ['일러스트', '캐릭터', '배경', '웹툰'] },
    style: { label: '그림체', options: ['SD', '만화풍', '반실사'] },
    mood: { label: '분위기', options: ['몽환적인', '따뜻한', '발랄한', '시원한'] },
}

export type FilterKey = keyof typeof artistFilters

export const filterKeys: FilterKey[] = ['field', 'style', 'mood']

export type Artist = {
    id: string
    name: string
    tags: string[]
    categories: Record<FilterKey, string[]>
    bio: string
    works: ArtistWork[]
}

export type ArtistWork = {
    id: string
    kind: 'virtual' | 'story'
    src: string
    title: string | null
}
