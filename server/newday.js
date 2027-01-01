// When a new day's words and grammar can be added, both at once. In the morning rather than at midnight, so ones added late at
// night still belong to the day before.
const HOUR = 7
const at = (days) => { const t = new Date(Date.now()); t.setDate(t.getDate() + (t.getHours() < HOUR ? -1 : 0) + days); return t.setHours(HOUR, 0, 0, 0) }
export const began = () => at(0)
export const next = () => at(1)
export const today = () => new Date(began()).toLocaleDateString('sv')
