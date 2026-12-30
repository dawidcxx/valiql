/** Both sides use bracketed parameters and dot-separated edge paths, e.g. fields[author.todos]. */
export function parameter(name: string, path: string) {
  return path === "" ? name : `${name}[${path}]`;
}

export function childPath(path: string, edge: string) {
  return path === "" ? edge : `${path}.${edge}`;
}
