import type { AppState, Finding } from '../../shared/model'
import { answerChoices, hasUnansweredQuestion, latestAnswers, questionOptions, threadAuthorName, THREAD_TEXT_LIMIT,
  type AnswerValue, type ReviewerThreadCommand, type ThreadAnswer, type ThreadEntry, type ThreadQuestion } from '../../shared/threads'
import './threads.css'

function el<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string, className?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  if (text !== undefined) node.textContent = text
  if (className) node.className = className
  return node
}
function button(text: string, key: string, click: () => void): HTMLButtonElement {
  const node = el('button', text)
  node.type = 'button'
  node.dataset.threadFocus = key
  node.addEventListener('click', click)
  return node
}
const dateTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })
function time(at: string, updated = false): HTMLElement {
  const node = el('time', `${updated ? 'Edited ' : ''}${dateTime.format(new Date(at))}`)
  node.dateTime = at
  return node
}

function answerLines(question: ThreadQuestion, value: AnswerValue): string {
  return value.text ?? [...answerChoices(question, value), ...(value.other ? [`Other: ${value.other}`] : [])].join('\n')
}

type Draft = { text: string; other: string; options: Set<number>; useOther: boolean; busy?: boolean; error?: string }
type Comment = { text: string; replyTo?: string; busy?: boolean; error?: string }
type ThreadView = { all: boolean; comment?: Comment; answers: Map<string, Draft> }

export function waitingBadge(finding: Finding): HTMLElement | undefined {
  if (hasUnansweredQuestion(finding)) return el('span', 'Waiting on you', 'thread-waiting')
}

// Restore the specific control and caret when incoming agent activity redraws the card.
export function rememberThreadFocus(host: HTMLElement): ((root: HTMLElement) => void) | undefined {
  const active = document.activeElement as HTMLElement | null
  const key = active?.dataset.threadFocus
  const id = active?.closest<HTMLElement>('article[data-finding-id]')?.dataset.findingId
  if (!key || !id || !active || !host.contains(active)) return
  const selection = active instanceof HTMLTextAreaElement ? [active.selectionStart, active.selectionEnd] as const : undefined
  return root => {
    const card = root.querySelector<HTMLElement>(`article[data-finding-id="${CSS.escape(id)}"]`)
    const next = card?.querySelector<HTMLElement>(`[data-thread-focus="${CSS.escape(key)}"]`)
    next?.focus({ preventScroll: true })
    if (selection && next instanceof HTMLTextAreaElement) next.setSelectionRange(...selection)
  }
}

export function createThreadCards(save: (command: ReviewerThreadCommand) => Promise<AppState>, apply: (state: AppState) => void) {
  const views = new Map<string, ThreadView>()
  function render(finding: Finding): HTMLElement {
    const id = finding.id
    const entries = finding.thread ?? []
    const answers = latestAnswers(entries)
    const byId = new Map(entries.map(entry => [entry.id, entry]))
    const view = views.get(id) ?? { all: false, answers: new Map<string, Draft>() }
    const section = el('section', undefined, 'finding-thread')
    section.setAttribute('aria-label', 'Finding thread')

    function refresh(focus?: string): void {
      if (!section.isConnected) return
      draw()
      if (focus) section.querySelector<HTMLElement>(`[data-thread-focus="${CSS.escape(focus)}"]`)?.focus()
    }

    async function submit(command: ReviewerThreadCommand, draft: Comment | Draft, complete: () => void): Promise<void> {
      if (draft.busy) return
      draft.busy = true
      draft.error = undefined
      refresh()
      try {
        const state = await save(command)
        complete()
        apply(state)
      } catch (error) {
        draft.busy = false
        draft.error = error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': Error: /, '') : String(error)
        // The form may have been redrawn by other activity while this request was pending.
        if (views.get(id) === view) redrawers.get(id)?.()
      }
    }

    function display(entry: ThreadEntry): string {
      if (entry.kind !== 'answer') return entry.text
      const question = byId.get(entry.replyTo) as ThreadQuestion
      return answerLines(question, entry.value)
    }

    function quote(entry: ThreadEntry): HTMLElement {
      const text = display(entry).replace(/\s+/g, ' ')
      return el('blockquote', `${threadAuthorName(entry)}: ${text.length > 100 ? `${text.slice(0, 100)}…` : text}`, 'thread-quote')
    }

    function textarea(label: string, key: string, value: string, edit: (next: string) => void): HTMLLabelElement {
      const wrapper = el('label', label, 'thread-field')
      const input = el('textarea')
      input.dataset.threadFocus = key
      input.maxLength = THREAD_TEXT_LIMIT
      input.rows = 2
      input.required = true
      input.value = value
      input.addEventListener('input', () => edit(input.value))
      wrapper.append(input)
      return wrapper
    }

    function startComment(replyTo?: string): void {
      if (view.comment?.busy) return
      view.comment = { replyTo, text: view.comment?.text ?? '' }
      refresh('comment-text')
    }

    function editAnswer(question: ThreadQuestion, previous: ThreadAnswer): void {
      const value = previous.value
      view.answers.set(question.id, { text: value.text ?? '', other: value.other ?? '',
        options: new Set(value.choices), useOther: !!value.other })
      refresh(`${question.id}:first`)
    }

    function optionText(option: { label: string; explanation?: string; recommended?: boolean }): HTMLElement {
      const content = el('span', undefined, 'thread-option-text')
      content.append(el('span', option.label))
      if (option.recommended) content.append(el('span', 'Recommended', 'thread-recommended'))
      if (option.explanation) content.append(el('small', option.explanation))
      return content
    }

    function errorMessage(form: HTMLElement, message: string | undefined): void {
      if (!message) return
      const error = el('p', message, 'thread-error')
      error.setAttribute('role', 'alert')
      form.append(error)
    }

    function answerForm(question: ThreadQuestion, previous?: ThreadAnswer): HTMLFormElement {
      const key = question.id
      const edit = (): Draft => {
        let draft = view.answers.get(key)
        if (!draft) {
          draft = { text: '', other: '', options: new Set(), useOther: false }
          view.answers.set(key, draft)
          views.set(id, view)
        }
        return draft
      }
      const draft = view.answers.get(key)
      const form = el('form', undefined, 'thread-form')
      const group = el('fieldset')
      group.disabled = !!draft?.busy
      const legend = el('legend', question.type === 'multiple' ? 'Choose one or more' : question.type === 'text' ? 'Write your answer' : 'Choose one')
      group.append(legend)
      if (previous) group.append(el('p', previous.reads && Object.keys(previous.reads).length
        ? 'An agent read your answer. Your change will be posted as a new answer.' : 'No agent has read your answer. You can still change it in place.', 'hint'))
      if (question.type === 'text') group.append(textarea('Your answer', `${key}:first`, draft?.text ?? '', value => { edit().text = value }))
      else {
        const multiple = question.type === 'multiple'
        const otherText = textarea('Your other answer', `${key}:other-text`, draft?.other ?? '', value => { edit().other = value })
        const otherField = otherText.querySelector('textarea')!
        function toggleOther(on: boolean): void {
          otherText.hidden = !on
          otherField.disabled = !on
        }
        toggleOther(!!draft?.useOther)
        const options = questionOptions(question)
        for (const [index, option] of [...options, { label: 'Other…' }].entries()) {
          const other = index === options.length
          const label = el('label', undefined, 'thread-option')
          const input = el('input')
          input.type = multiple ? 'checkbox' : 'radio'
          input.name = 'answer'
          input.dataset.threadFocus = `${key}:${index === 0 ? 'first' : index}`
          input.checked = other ? !!draft?.useOther : !!draft?.options.has(index)
          input.addEventListener('change', () => {
            const changed = edit()
            if (!multiple) {
              changed.options.clear()
              changed.useOther = false
            }
            if (other) changed.useOther = input.checked
            else if (input.checked) changed.options.add(index)
            else changed.options.delete(index)
            toggleOther(changed.useOther)
          })
          label.append(input, optionText(option))
          group.append(label)
        }
        group.append(otherText)
      }
      const post = el('button', previous ? 'Save answer' : 'Post answer', 'primary')
      post.dataset.threadFocus = `${key}:post`
      const controls = el('div', undefined, 'thread-actions')
      controls.append(post)
      if (previous) controls.append(button('Cancel', `${key}:cancel`, () => {
        view.answers.delete(key)
        refresh(`${previous.id}:change`)
      }))
      group.append(controls)
      form.append(group)
      errorMessage(form, draft?.error)
      form.addEventListener('submit', event => {
        event.preventDefault()
        const input = edit()
        const value = question.type === 'text' ? { text: input.text } : {
          ...(input.options.size ? { choices: [...input.options].sort((a, b) => a - b) } : {}),
          ...(input.useOther ? { other: input.other } : {})
        }
        void submit({ findingId: id, kind: 'answer', questionId: key, value }, input, () => { view.answers.delete(key) })
      })
      return form
    }

    function drawEntry(entry: ThreadEntry): HTMLElement {
      const item = el('li', undefined, 'thread-entry')
      item.dataset.threadKind = entry.kind
      const reply = entry.replyTo && byId.get(entry.replyTo)
      const superseded = entry.kind === 'answer' && answers.get(entry.replyTo)?.id !== entry.id
      const meta = el('div', undefined, 'thread-meta')
      meta.append(el('strong', threadAuthorName(entry)), time(entry.at))
      if (entry.kind === 'question') meta.append(el('span', 'Question', 'thread-type'))
      if (entry.kind === 'answer') {
        meta.append(el('span', superseded ? 'Superseded' : 'Answer', 'thread-type'))
        if (entry.updatedAt) meta.append(time(entry.updatedAt, true))
      }
      item.append(meta)
      if (reply) item.append(quote(reply))
      item.append(el('p', display(entry), 'thread-prose'))
      if (entry.kind === 'question') {
        const previous = answers.get(entry.id)
        if (!previous || view.answers.has(entry.id)) item.append(answerForm(entry, previous))
        else if (entry.type !== 'text') {
          const list = el('ul', undefined, 'thread-options')
          for (const option of questionOptions(entry)) {
            const item = el('li')
            item.append(optionText(option))
            list.append(item)
          }
          item.append(list)
        }
      }
      const controls = el('div', undefined, 'thread-actions')
      controls.append(button('Reply', `${entry.id}:reply`, () => startComment(entry.id)))
      if (entry.kind === 'answer' && !superseded && reply && reply.kind === 'question')
        controls.append(button('Change answer', `${entry.id}:change`, () => editAnswer(reply, entry)))
      item.append(controls)
      return item
    }

    function draw(): void {
      section.replaceChildren()
      const head = el('div', undefined, 'thread-heading')
      head.append(el('h4', entries.length ? `Thread (${entries.length})` : 'Thread'))
      head.append(button('Add comment', 'add-comment', () => startComment()))
      section.append(head)
      if (entries.length) {
        // Do not bury unanswered questions or an open editor under newer comments.
        const shown = view.all ? entries : entries.filter((entry, index) => index >= entries.length - 3 ||
          entry.kind === 'question' && (!answers.has(entry.id) || view.answers.has(entry.id)))
        const hidden = entries.length - shown.length
        if (hidden || view.all) section.append(button(view.all ? 'Show recent' : `Show all (${hidden} more)`, 'thread-expand', () => {
          view.all = !view.all
          refresh('thread-expand')
        }))
        const list = el('ol', undefined, 'thread-list')
        for (const entry of shown) list.append(drawEntry(entry))
        section.append(list)
      }
      if (view.comment) {
        const draft = view.comment
        const form = el('form', undefined, 'thread-form')
        const reply = draft.replyTo && byId.get(draft.replyTo)
        if (reply) form.append(quote(reply))
        const group = el('fieldset')
        group.disabled = !!draft.busy
        group.append(textarea(reply ? 'Your reply' : 'Your comment', 'comment-text', draft.text, value => { draft.text = value }))
        const controls = el('div', undefined, 'thread-actions')
        const post = el('button', 'Post comment', 'primary')
        post.dataset.threadFocus = 'comment-post'
        controls.append(post, button('Cancel', 'comment-cancel', () => {
          delete view.comment
          refresh(draft.replyTo ? `${draft.replyTo}:reply` : 'add-comment')
        }))
        group.append(controls)
        form.append(group)
        errorMessage(form, draft.error)
        form.addEventListener('submit', event => {
          event.preventDefault()
          void submit({ findingId: id, kind: 'comment', text: draft.text, replyTo: draft.replyTo }, draft, () => { delete view.comment })
        })
        section.append(form)
      }
      if (view.all || view.comment || view.answers.size) views.set(id, view)
      else views.delete(id)
    }

    draw()
    redrawers.set(id, refresh)
    return section
  }
  // Release the previous render's DOM when either card surface is refreshed.
  const redrawers = new Map<string, () => void>()
  function reset(): void { redrawers.clear() }
  return { render, reset }
}
