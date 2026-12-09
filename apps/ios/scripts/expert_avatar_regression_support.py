"""Keep unrelated UI harnesses offline at the expert-image service boundary.

The production AgentAvatarIcon and reference parser are unchanged. Network image
loading is covered by ExpertAvatarTests and expert-avatar-regression instead.
"""
from pathlib import Path
import shutil


def prepare_offline_expert_avatars(repo: Path, root: Path):
    shutil.copy(repo / 'LobsterAI/Remote/ExpertAvatarCatalog.swift', root)
    (root / 'ExpertAvatarView.swift').write_text('''import SwiftUI
struct ExpertAvatarView: View {
    let icon: String
    let size: CGFloat
    var body: some View {
        Image("agent-expert-default").resizable().scaledToFill()
            .frame(width: size, height: size).clipShape(Circle()).accessibilityHidden(true)
    }
}
''')
