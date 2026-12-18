import { useEffect, useState } from 'react'
import { supabase } from './supabase'

// ⭐ 기존 Supabase 인증 상태 재사용
export function useSupabaseUser() {
    const [user, setUser] = useState<string | null | undefined>(undefined)
    // 초기 세션과 로그인 상태 변경을 함께 확인
    useEffect(() => {
        let active = true
        let changed = false
        const { data } = supabase.auth.onAuthStateChange(
            (_event, session) => {
                changed = true
                if (active) setUser(session?.user.id ?? null)
            }
        )
        void supabase.auth.getSession().then(({ data }) => {
            if (active && !changed) {
                setUser(data.session?.user.id ?? null)
            }
        }).catch(() => {
            if (active && !changed) setUser(null)
        })
        return () => {
            active = false
            data.subscription.unsubscribe()
        }
    }, [])
    return user
}
