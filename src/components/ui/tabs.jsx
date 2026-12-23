import * as React from "react"
import * as TabsPrimitive from "@radix-ui/react-tabs"

import { cn } from "@/lib/utils"
import { useIsMobile } from "@/hooks/use-mobile"
import PhoneSectionPicker from "@/components/mobile/PhoneSectionPicker"

// The current tab and a way to change it, so a TabsList can draw the phone
// section picker below. Tabs keeps the value itself when the page does not.
const TabsValueContext = React.createContext(null)

const Tabs = React.forwardRef(({ value, defaultValue, onValueChange, ...props }, ref) => {
  const [inner, setInner] = React.useState(defaultValue)
  const current = value !== undefined ? value : inner
  const setValue = React.useCallback((v) => {
    if (value === undefined) setInner(v)
    onValueChange?.(v)
  }, [value, onValueChange])
  const ctx = React.useMemo(() => ({ value: current, setValue }), [current, setValue])
  return (
    <TabsValueContext.Provider value={ctx}>
      <TabsPrimitive.Root ref={ref} value={current} onValueChange={setValue} {...props} />
    </TabsValueContext.Provider>
  )
})
Tabs.displayName = TabsPrimitive.Root.displayName

// More tabs than this on a phone: show the section picker instead of a row.
const PHONE_PICKER_MIN_TABS = 6

function collectTriggers(children, out = []) {
  React.Children.forEach(children, (child) => {
    if (!React.isValidElement(child)) return
    if (child.type === React.Fragment) collectTriggers(child.props.children, out)
    else if (child.type === TabsTrigger) out.push(child)
  })
  return out
}

const TabsList = React.forwardRef(({ className, children, ...props }, ref) => {
  const isMobile = useIsMobile()
  const ctx = React.useContext(TabsValueContext)
  const triggers = isMobile && ctx ? collectTriggers(children) : []
  if (triggers.length >= PHONE_PICKER_MIN_TABS) {
    return (
      <PhoneSectionPicker
        className="mb-1"
        value={ctx.value}
        onChange={ctx.setValue}
        items={triggers.map((t) => ({ value: t.props.value, label: t.props.children, disabled: t.props.disabled }))}
      />
    )
  }
  return (
    <TabsPrimitive.List
      ref={ref}
      className={cn(
        "inline-flex h-9 items-center justify-center rounded-lg bg-muted p-1 text-muted-foreground",
        // Phones: a few tabs wrap onto a second line instead of running off
        // the screen or swiping sideways, with taller tap targets.
        "max-md:h-auto max-md:min-h-11 max-md:max-w-full max-md:flex-wrap max-md:justify-start max-md:gap-1",
        className
      )}
      {...props}>
      {children}
    </TabsPrimitive.List>
  )
})
TabsList.displayName = TabsPrimitive.List.displayName

const TabsTrigger = React.forwardRef(({ className, ...props }, ref) => (
  <TabsPrimitive.Trigger
    ref={ref}
    className={cn(
      "inline-flex items-center justify-center whitespace-nowrap rounded-md px-3 py-1 text-sm max-md:h-9 max-md:min-h-0 max-md:shrink-0 max-md:px-3.5 font-medium ring-offset-background transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:pointer-events-none disabled:opacity-50 data-[state=active]:bg-background data-[state=active]:text-foreground data-[state=active]:shadow",
      className
    )}
    {...props} />
))
TabsTrigger.displayName = TabsPrimitive.Trigger.displayName

const TabsContent = React.forwardRef(({ className, ...props }, ref) => (
  <TabsPrimitive.Content
    ref={ref}
    className={cn(
      "mt-2 ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2",
      className
    )}
    {...props} />
))
TabsContent.displayName = TabsPrimitive.Content.displayName

export { Tabs, TabsList, TabsTrigger, TabsContent }
