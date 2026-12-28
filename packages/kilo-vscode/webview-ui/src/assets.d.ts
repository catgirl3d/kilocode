declare module "*.svg" {
  const src: string
  export default src
}

declare module "*.css"
declare module "@kilocode/kilo-ui/styles"

declare module "*?worker&url" {
  const src: string
  export default src
}

// fork_change start
declare module "*.txt" {
  const text: string
  export default text
}
// fork_change end
