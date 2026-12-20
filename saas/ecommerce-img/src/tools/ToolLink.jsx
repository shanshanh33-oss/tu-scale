// Leave modified clicks, new tabs and the browser's link menu native.
export default function ToolLink({ href, navigate, children, ...props }) {
  function handleClick(event) {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey ||
        event.shiftKey || event.altKey || event.currentTarget.target || event.currentTarget.hasAttribute('download')) return
    event.preventDefault()
    navigate(href)
  }

  return <a {...props} href={href} onClick={handleClick}>{children}</a>
}
