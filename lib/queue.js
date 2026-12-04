/**
 * ============================================================
 *  FairQueue — طابور عادل لدعم عدد كبير من المستخدمين
 * ============================================================
 *
 * المشكلة: لو 20 مستخدم بعتوا فيديو في نفس اللحظة وبوت واحد
 * بيعالج واحد-واحد، اللي جاي آخر هيستنى كتير — واللي عنده
 * فيديوهات كتير هياخد الخدمة كلها قبله.
 *
 * الحل: طابور **عادل** بيدور على المستخدمين (round-robin):
 *
 *   ┌─ المستخدم A: [1] [2] [3]        ← كل مستخدم بياخد دوره
 *   ├─ المستخدم B: [1]                 بين الناس (مش كل طلباته ورا بعض)
 *   └─ المستخدم C: [1] [2]
 *
 *   التنفيذ: A1 → B1 → C1 → A2 → C2 → A3
 *           (بحد أقصى PER_USER لكل مستخدم في نفس الوقت)
 *
 * كمان:
 *   • حد أقصى لطول الطابور (MAX_QUEUE) → رسالة "البوت مشغول" بدل انتظار لانهائي
 *   • حد أقصى للانتظار (QUEUE_TIMEOUT) → مفيش طلب بيعلّق للأبد
 *   • إحصاءات كاملة (done/failed/timedOut/rejected) للـhealth check
 */

/** الخطأ اللي بيطلع لو الطابور مليان */
export class QueueBusyError extends Error {
    constructor(limit) {
        super(`😅 البوت مشغول دلوقتي (${limit} طلب في الانتظار).\nجرّب تاني بعد دقيقة 🙏`)
        this.name = 'QueueBusyError'
        this.code = 'QUEUE_BUSY'
    }
}

/** الخطأ اللي بيطلع لو الانتظار طول أكتر من الحد */
export class QueueTimeoutError extends Error {
    constructor(sec) {
        super(`⏳ طلبك استنى ${sec} ثانية في الزحمة ولسه ما وصلش.\nجرّب تاني بعد شوية 🙏`)
        this.name = 'QueueTimeoutError'
        this.code = 'QUEUE_TIMEOUT'
    }
}

export function isQueueError(err) {
    return err?.code === 'QUEUE_BUSY' || err?.code === 'QUEUE_TIMEOUT'
}

export class FairQueue {
    /**
     * @param {object} opts
     * @param {number} [opts.concurrency=2]  عمليات متوازية إجمالاً
     * @param {number} [opts.perUser=1]      عمليات متوازية لكل مستخدم
     * @param {number} [opts.maxQueue=50]    أقصى عدد طلبات في الانتظار
     * @param {number} [opts.timeoutMs=180000] أقصى وقت انتظار
     */
    constructor({ concurrency = 2, perUser = 1, maxQueue = 50, timeoutMs = 180_000 } = {}) {
        this.concurrency = Math.max(1, Number(concurrency) || 1)
        this.perUser = Math.max(1, Number(perUser) || 1)
        this.maxQueue = Math.max(0, Number(maxQueue) || 0)
        this.timeoutMs = Math.max(0, Number(timeoutMs) || 0)

        this._queuedDrain = false
        this._activeTotal = 0
        this._activeByUser = new Map()   // userKey → عدد شغال
        this._queues = new Map()         // userKey → [task, ...] (الترتيب = دور الخدمة)

        this.stats = {
            done: 0,
            failed: 0,
            rejected: 0,
            timedOut: 0,
            peakActive: 0,
            peakQueued: 0,
            usersServed: new Set()
        }
    }

    /* ---------------- معلومات للحظية ---------------- */
    get activeCount() { return this._activeTotal }
    get queuedCount() {
        let n = 0
        for (const q of this._queues.values()) n += q.length
        return n
    }
    get usersWaiting() { return this._queues.size }

    getEncoderStats() {
        return {
            active: this._activeTotal,
            queued: this.queuedCount,
            usersWaiting: this.usersWaiting,
            concurrency: this.concurrency,
            perUser: this.perUser,
            maxQueue: this.maxQueue,
            done: this.stats.done,
            failed: this.stats.failed,
            timedOut: this.stats.timedOut,
            rejected: this.stats.rejected,
            peakActive: this.stats.peakActive,
            peakQueued: this.stats.peakQueued,
            uniqueUsers: this.stats.usersServed.size
        }
    }

    /**
     * بيضيف مهمة للطابور ويرجع وعد بنتيجتها.
     * @param {string} userKey  معرّف المستخدم (jid مثلاً)
     * @param {() => Promise<any>} fn  المهمة
     */
    push(userKey, fn) {
        const key = String(userKey || 'anon')

        // الطابور مليان؟
        if (this.maxQueue > 0 && this.queuedCount >= this.maxQueue) {
            this.stats.rejected++
            return Promise.reject(new QueueBusyError(this.maxQueue))
        }

        return new Promise((resolve, reject) => {
            const task = { fn, resolve, reject, timer: null }

            // مؤقّت الانتظار (بيتشال أول ما المهمة تبدأ)
            if (this.timeoutMs > 0) {
                task.timer = setTimeout(() => {
                    this._removeTask(key, task)
                    this.stats.timedOut++
                    reject(new QueueTimeoutError(Math.round(this.timeoutMs / 1000)))
                    this._drain()
                }, this.timeoutMs)
                // ميعطّلش خروج العملية (مهم في السيرفرات)
                task.timer.unref?.()
            }

            let q = this._queues.get(key)
            if (!q) {
                q = []
                this._queues.set(key, q)
            }
            q.push(task)

            if (this.queuedCount > this.stats.peakQueued) {
                this.stats.peakQueued = this.queuedCount
            }

            // ⚠️ تـأجيل الـdrain لميكروتاسك: لو 3 مستخدمين عملوا push في نفس
            // اللحظة (Promise.all / حلقة متزامنة)، لازم كلهم يتسجلوا الأول
            // قبل ما نختار مين يبدأ — وإلا أول واحد ياخد دورين.
            if (this._queuedDrain) return
            this._queuedDrain = true
            Promise.resolve().then(() => {
                this._queuedDrain = false
                this._drain()
            })
        })
    }

    /* ---------------- داخلي ---------------- */

    _removeTask(key, task) {
        const q = this._queues.get(key)
        if (!q) return
        const i = q.indexOf(task)
        if (i >= 0) q.splice(i, 1)
        if (!q.length) this._queues.delete(key)
    }

    /**
     * بيدور على المستخدم اللي عليه الدور (round-robin حقيقي).
     *
     * الطريقة: بعد ما نخدم مستخدم، بننقله لآخر الـMap.
     * فاللي بعده بيبقى في الأول → كل واحد بياخد دوره بالظبط.
     *
     *   A:[1,2] B:[1] C:[1]
     *   نخدم A → الترتيب B, C, A
     *   نخدم B → C, A, B
     *   نخدم C → A, B, C   ← دورة كاملة، مفيش حد بيتخطّى
     *
     * (الطريقة القديمة بمؤشر رقمي كانت بتـreset لما الطابور يبقى
     *  فيه مستخدم واحد، فمستخدم كان بياخد دورين ورا بعض.)
     */
    _nextKey() {
        for (const [key, q] of this._queues) {
            if (!q.length) continue
            const active = this._activeByUser.get(key) || 0
            if (active >= this.perUser) continue

            // انقله لآخر الطابور = دوره جاي بعد الباقي
            this._queues.delete(key)
            this._queues.set(key, q)
            return key
        }
        return null
    }

    _drain() {
        while (this._activeTotal < this.concurrency) {
            const key = this._nextKey()
            if (!key) break

            const q = this._queues.get(key)
            const task = q?.shift()
            if (!task) {
                this._queues.delete(key)
                continue
            }
            if (!q.length) this._queues.delete(key)

            // المهمة بدأت — مفيش داعي لمؤقت الانتظار
            if (task.timer) clearTimeout(task.timer)
            task.timer = null

            this._activeTotal++
            this._activeByUser.set(key, (this._activeByUser.get(key) || 0) + 1)
            if (this._activeTotal > this.stats.peakActive) {
                this.stats.peakActive = this._activeTotal
            }

            Promise.resolve()
                .then(() => task.fn())
                .then(
                    (value) => {
                        this.stats.done++
                        this.stats.usersServed.add(key)
                        task.resolve(value)
                    },
                    (err) => {
                        this.stats.failed++
                        this.stats.usersServed.add(key)
                        task.reject(err)
                    }
                )
                .finally(() => {
                    this._activeTotal--
                    const left = (this._activeByUser.get(key) || 1) - 1
                    if (left <= 0) this._activeByUser.delete(key)
                    else this._activeByUser.set(key, left)
                    this._drain()
                })
        }
    }
}
