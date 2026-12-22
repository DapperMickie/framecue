import { execFile } from 'node:child_process'
import { screen, type Display } from 'electron'
import { cleanTarget, type Target } from '../shared/selection'

// Limit collection to visible controls of the active window. Never query
// values or text content. The helper exits after one snapshot.
const linux = String.raw`
import ctypes as c,json
a=c.CDLL('libatspi.so.0')
P,I,S=c.c_void_p,c.c_int,c.c_char_p
def fn(name,result,*args):
 f=getattr(a,'atspi_'+name);f.restype=result;f.argtypes=args;return f
a.atspi_init()
a.atspi_set_timeout(100,300)
desktop=fn('get_desktop',P,I)(0)
count=fn('accessible_get_child_count',I,P,P)
child=fn('accessible_get_child_at_index',P,P,I,P)
states=fn('accessible_get_state_set',P,P)
has=fn('state_set_contains',I,P,I)
role=fn('accessible_get_role_name',S,P,P)
name=fn('accessible_get_name',S,P,P)
component=fn('accessible_get_component_iface',P,P)
bounds=fn('component_get_extents',c.POINTER(I),P,I,P)
def children(obj):
 for i in range(min(count(obj,None),120)):
  node=child(obj,i,None)
  if node:yield node
def text(s):return (s or b'').decode('utf8','replace')[:64]
out=[]
budget=500
def visit(node,depth):
 global budget
 if budget<=0 or depth>16:return
 budget-=1
 state=states(node)
 if not state or not has(state,25):return
 r=text(role(node,None))
 if r in ['password text','entry','text','paragraph','document text']:return
 comp=component(node)
 rect=bounds(comp,0,None) if comp else None
 if rect and rect[2]>5 and rect[3]>5:
  out.append([*rect[:4],appname,r,text(name(node,None)) if r in ['push button','button','check box','radio button','menu item','page tab','toggle button'] else ''])
 for sub in children(node):visit(sub,depth+1)
if desktop:
 for app in children(desktop):
  appname=text(name(app,None))
  if appname.lower() in ['framecue','xfwm4']:continue
  for win in children(app):
   st=states(win)
   if st and has(st,1):
    visit(win,0)
    if out:print(json.dumps(out));quit()
print('[]')
`
const windows = String.raw`
[Console]::OutputEncoding=[Text.Encoding]::UTF8
Add-Type -AssemblyName UIAutomationClient
$walker=[Windows.Automation.TreeWalker]::ControlViewWalker
$focused=[Windows.Automation.AutomationElement]::FocusedElement
$root=$focused
while($root){
 $parent=$walker.GetParent($root)
 if(!$parent -or $parent.Equals([Windows.Automation.AutomationElement]::RootElement)){break}
 $root=$parent
}
if(!$root){return}
$app=(Get-Process -Id $root.Current.ProcessId).ProcessName
$list=[Collections.ArrayList]::new()
function Visit($el,$depth){
 if($depth -gt 14 -or $list.Count -ge 400){return}
 $current=$el.Current
 if($current.IsOffscreen -or $current.IsPassword){return}
 $rect=$current.BoundingRectangle
 $role=$current.ControlType.ProgrammaticName.Split('.')[-1]
 if($role -in 'Edit','Text'){return}
 $label=''
 if($role -in 'Button','MenuItem','CheckBox','TabItem','RadioButton'){$label=$current.Name}
 if($rect.Width -gt 5 -and $rect.Height -gt 5){
 [void]$list.Add(@($rect.X,$rect.Y,$rect.Width,$rect.Height,$app,$role,$label))
 }
 $node=$walker.GetFirstChild($el)
 while($node -and $list.Count -lt 400){
 Visit $node ($depth+1)
 $node=$walker.GetNextSibling($node)
 }
}
Visit $root 0
# Legacy WinForms providers can expose a focused HWND but no children.
# Preserve its bounds without reading a name or walking another subtree.
if($list.Count -le 1 -and $focused -and !$focused.Equals($root)){
 $c=$focused.Current
 $r=$c.BoundingRectangle
 if($c.ProcessId -eq $root.Current.ProcessId -and !$c.IsOffscreen -and !$c.IsPassword -and
    $c.ControlType.ProgrammaticName -eq "ControlType.Pane" -and $r.Width -gt 5 -and $r.Height -gt 5){
  [void]$list.Add(@($r.X,$r.Y,$r.Width,$r.Height,$app,"Pane",""))
 }
}
ConvertTo-Json -InputObject $list -Compress
`
const mac = String.raw`
const sys=Application('System Events')
const app=sys.applicationProcesses.whose({frontmost:true})[0]
const name=app.name(),result=[]
function visit(node,depth){
 if(depth>14||result.length>=400)return
 try{
 const role=node.role()
 if(['AXTextField','AXTextArea','AXStaticText','AXSecureTextField'].includes(role))return
 const [x,y]=node.position(),[w,h]=node.size()
 const title=['AXButton','AXCheckBox','AXRadioButton','AXMenuItem'].includes(role)?node.title():''
 if(w>5&&h>5)result.push([x,y,w,h,name,role,title])
 for(const child of node.uiElements())visit(child,depth+1)
 }catch{}
}
visit(app.windows[0],0)
JSON.stringify(result)
`
export function controls(display: Display): Promise<Target[]> {
  if (process.env.XDG_SESSION_TYPE === 'wayland') return Promise.resolve([])
  const [file, ...args] =
    process.platform === 'win32'
      ? [
          process.env.SystemRoot + '\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          windows,
        ]
      : process.platform === 'darwin'
        ? ['/usr/bin/osascript', '-l', 'JavaScript', '-e', mac]
        : ['/usr/bin/python3', '-I', '-c', linux]
  return new Promise((resolve) =>
    execFile(file, args, { windowsHide: true, timeout: 1200, maxBuffer: 256000 }, (err, stdout) => {
      if (err) return resolve([])
      try {
        // UI Automation reports physical pixels. A secondary display's origin
        // depends on its neighbours and cannot be scaled by its own DPI.
        const b =
          process.platform === 'win32' ? screen.dipToScreenRect(null, display.bounds) : display.bounds
        const s = process.platform === 'linux' ? display.scaleFactor : 1
        const rows: unknown[][] = JSON.parse(stdout)
        resolve(
          rows.flatMap(([x, y, w, h, app, role, name]) => {
            const t = cleanTarget({
              x: (Number(x) / s - b.x) / b.width,
              y: (Number(y) / s - b.y) / b.height,
              width: Number(w) / s / b.width,
              height: Number(h) / s / b.height,
              app,
              role,
              name,
            })
            return t ? [t] : []
          }),
        )
      } catch {
        resolve([])
      }
    }),
  )
}
