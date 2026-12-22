"""Regenerate the offline Excel fallback from the Plangothic Web V2.9.5795 release.

Use Python with fonttools 4.69.1 and brotli 1.2.1. Pass the original release ZIP
listed in resources/sheet-licenses/manifest.json as the single argument.
"""
from hashlib import sha256
from io import BytesIO
from pathlib import Path
import sys
from zipfile import ZipFile

from fontTools import subset
from fontTools.ttLib import TTFont

ARCHIVE_SHA256 = '60afb0297395137f1f3812f30fff4930adf5f5d2b4ecdb5fd06f8fd74708b15c'
OUTPUT = Path(__file__).resolve().parents[1] / 'src/renderer/assets/office-fonts/LobsterCjkExtB-Regular.woff2'
# Use a distinct family and PostScript name for the modified font. Keep the upstream copyright.
NAMES = {1: 'Lobster CJK Ext B', 3: 'LobsterCjkExtB-Regular 1.0',
         4: 'Lobster CJK Ext B Regular', 6: 'LobsterCjkExtB-Regular'}


def build(archive: Path) -> None:
    data = archive.read_bytes()
    if sha256(data).hexdigest() != ARCHIVE_SHA256:
        raise ValueError('Unexpected Plangothic release archive')
    with ZipFile(BytesIO(data)) as package:
        source = package.read('Plangothic-Web-V2.9.5795/PlangothicP1-Regular.woff2')
    font = TTFont(BytesIO(source), recalcTimestamp=False)
    options = subset.Options()
    options.hinting = False
    options.layout_features = []
    options.name_IDs = [0, 1, 2, 3, 4, 5, 6, 13, 14]
    options.drop_tables += ['GSUB', 'GPOS', 'GDEF', 'DSIG', 'FFTM', 'meta']
    selected = range(0x20000, 0x2A6E0)
    subsetter = subset.Subsetter(options=options)
    subsetter.populate(unicodes=selected)
    subsetter.subset(font)
    for record in font['name'].names:
        if record.nameID in NAMES:
            record.string = NAMES[record.nameID].encode(record.getEncoding())
    font.flavor = 'woff2'
    result = BytesIO()
    font.save(result)
    if set(TTFont(result).getBestCmap()) != set(selected):
        raise ValueError('Extension B character coverage changed')
    OUTPUT.write_bytes(result.getvalue())
    print(OUTPUT.name, sha256(result.getvalue()).hexdigest())


if __name__ == '__main__':
    build(Path(sys.argv[1]))
