package com.youdao.lobsterai;

import io.noties.prism4j.Prism4j;
import io.noties.prism4j.annotations.PrismBundle;

// Java annotation processing keeps grammar generation independent of Kotlin/kapt.
@PrismBundle(include = {"javascript", "java", "kotlin", "swift", "python", "json",
        "markup", "css", "c", "cpp", "csharp", "go", "sql", "yaml", "markdown"},
        grammarLocatorClassName = ".RemoteCodeGrammarLocator")
final class RemoteCodeGrammars {
    static Prism4j create() {
        return new Prism4j(new RemoteCodeGrammarLocator());
    }
}
