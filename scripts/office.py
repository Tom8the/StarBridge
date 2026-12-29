"""Convert one legacy document in the disposable reader. Never use a host profile."""
from pathlib import Path
import subprocess
import sys
import time
import uno
from com.sun.star.beans import PropertyValue
from com.sun.star.document.MacroExecMode import NEVER_EXECUTE
from com.sun.star.document.UpdateDocMode import NO_UPDATE
from com.sun.star.connection import NoConnectException


def properties(**values):
    result = []
    for key, value in values.items():
        prop = PropertyValue()
        prop.Name, prop.Value = key, value
        result.append(prop)
    return tuple(result)


filters = {
    'docx': ('text.TextDocument', 'Office Open XML Text'),
    'xlsx': ('sheet.SpreadsheetDocument', 'Calc Office Open XML'),
    'pptx': ('presentation.PresentationDocument', 'Impress Office Open XML'),
}
source, target = map(Path, sys.argv[1:])
service, output_filter = filters[target.suffix[1:]]
pipe = 'pipe,name=starbridge;urp;StarOffice.ComponentContext'
proc = subprocess.Popen(['soffice', '--headless', '--norestore', '--nodefault', '--nofirststartwizard',
                         '-env:UserInstallation=file:///tmp/profile', '--accept=' + pipe])
try:
    local = uno.getComponentContext()
    resolver = local.ServiceManager.createInstanceWithContext('com.sun.star.bridge.UnoUrlResolver', local)
    for _ in range(150):
        try:
            ctx = resolver.resolve('uno:' + pipe)
            break
        except NoConnectException:
            if proc.poll() is not None:
                raise
            time.sleep(.1)
    else:
        raise TimeoutError()
    desktop = ctx.ServiceManager.createInstanceWithContext('com.sun.star.frame.Desktop', ctx)
    doc = desktop.loadComponentFromURL(source.as_uri(), '_blank', 0, properties(
        Hidden=True, ReadOnly=True, Silent=True, AsTemplate=False,
        MacroExecutionMode=NEVER_EXECUTE, UpdateDocMode=NO_UPDATE))
    if not doc or not doc.supportsService('com.sun.star.' + service):
        raise ValueError('unexpected Office document type')
    doc.storeToURL(target.as_uri(), properties(FilterName=output_filter, Overwrite=False))
    doc.close(True)
    desktop.terminate()
finally:
    try:
        proc.wait(timeout=2)
    except subprocess.TimeoutExpired:
        proc.kill()
