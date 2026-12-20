import ToolLink from './ToolLink.jsx'
import { TOOL_NAV } from './toolNavigation'

export default function ToolNavigation({ active, navigate }) {
  return (
    <nav aria-label="工具导航" className="order-2 flex w-full min-w-0 max-w-full items-center gap-1 overflow-x-auto pt-2 xl:order-none xl:w-auto xl:pt-0">
      {TOOL_NAV.map(item => (
        <ToolLink key={item.id} href={item.path} navigate={navigate}
          aria-current={active === item.id ? 'page' : undefined}
          className={`shrink-0 whitespace-nowrap rounded-lg border px-3 py-1.5 text-xs font-medium ${active === item.id ? 'border-indigo-200 bg-indigo-50 text-indigo-700' : 'border-transparent text-gray-600 hover:bg-gray-50'}`}>
          {item.label}
        </ToolLink>
      ))}
    </nav>
  )
}
