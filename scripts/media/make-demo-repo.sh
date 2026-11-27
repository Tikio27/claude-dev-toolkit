#!/usr/bin/env bash
# Create the small synthetic repository the demo runs in (a todo API with two tests).
# Usage: bash scripts/media/make-demo-repo.sh <new folder>
set -euo pipefail
D=${1:?usage: make-demo-repo.sh <new folder>}
[ -e "$D" ] && { echo "$D already exists" >&2; exit 1; }
mkdir -p "$D/src" "$D/test" && cd "$D"
git init -q && git config user.name Demo && git config user.email demo@example.invalid
printf '# todo-api (demo)\n\nA tiny in-memory todo API used to demo Claude Dev Toolkit.\n' > README.md
printf '{ "name": "todo-api-demo", "version": "0.1.0", "type": "module", "scripts": { "test": "node --test" } }\n' > package.json
cat > src/todos.js <<'JS'
const todos = new Map()
let nextId = 1

export function addTodo(title) {
  const todo = { id: nextId++, title, done: false }
  todos.set(todo.id, todo)
  return todo
}

export function listTodos() {
  return [...todos.values()]
}

export function completeTodo(id) {
  const todo = todos.get(id)
  if (!todo) throw new Error(`todo ${id} not found`)
  todo.done = true
  return todo
}
JS
cat > test/todos.test.js <<'JS'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { addTodo, listTodos, completeTodo } from '../src/todos.js'

test('add and list', () => {
  addTodo('write docs')
  assert.equal(listTodos().length, 1)
})

test('complete', () => {
  const t = addTodo('ship it')
  assert.equal(completeTodo(t.id).done, true)
})
JS
git add -A && git commit -q -m "todo API: add, list, complete"
echo "$D"
