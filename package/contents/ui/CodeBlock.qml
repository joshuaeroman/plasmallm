/*
    SPDX-FileCopyrightText: 2026 Joshua Roman
    SPDX-License-Identifier: GPL-2.0-or-later
*/

import QtQuick
import QtQuick.Layouts
import QtQuick.Controls as QQC2
import org.kde.plasma.components as PlasmaComponents
import org.kde.kirigami as Kirigami

import "codeBlocks.js" as CodeBlocks

Rectangle {
    id: codeBlock

    property string code: ""
    property string language: ""
    property bool isStreaming: false
    property bool _copied: false

    color: Kirigami.Theme.alternateBackgroundColor
    radius: 4
    border.color: Kirigami.Theme.disabledTextColor
    border.width: 1

    implicitHeight: mainLayout.implicitHeight + Kirigami.Units.smallSpacing * 2
    implicitWidth: parent ? parent.width : 300

    Timer {
        id: copiedResetTimer
        interval: 1500
        onTriggered: codeBlock._copied = false
    }

    ColumnLayout {
        id: mainLayout
        anchors.fill: parent
        anchors.margins: Kirigami.Units.smallSpacing
        spacing: Kirigami.Units.smallSpacing

        RowLayout {
            Layout.fillWidth: true
            spacing: Kirigami.Units.smallSpacing

            Kirigami.Icon {
                source: CodeBlocks.iconForLanguage(codeBlock.language)
                Layout.preferredWidth: Kirigami.Units.iconSizes.small
                Layout.preferredHeight: Kirigami.Units.iconSizes.small
            }

            PlasmaComponents.Label {
                Layout.fillWidth: true
                text: codeBlock.language !== "" ? codeBlock.language : i18n("Code")
                font.bold: true
                elide: Text.ElideRight
            }

            PlasmaComponents.BusyIndicator {
                visible: codeBlock.isStreaming
                running: codeBlock.isStreaming
                Layout.preferredWidth: Kirigami.Units.iconSizes.small
                Layout.preferredHeight: Kirigami.Units.iconSizes.small
            }

            PlasmaComponents.ToolButton {
                visible: codeBlock.code.length > 0
                icon.name: codeBlock._copied ? "dialog-ok-apply" : "edit-copy"
                onClicked: {
                    codeBlock.copyToClipboard(codeBlock.code);
                    codeBlock._copied = true;
                    copiedResetTimer.restart();
                }
                PlasmaComponents.ToolTip.text: codeBlock._copied ? i18n("Copied") : i18n("Copy code")
                PlasmaComponents.ToolTip.delay: Kirigami.Units.toolTipDelay
                PlasmaComponents.ToolTip.visible: hovered && PlasmaComponents.ToolTip.text !== ""
            }
        }

        QQC2.ScrollView {
            id: codeScroll
            readonly property bool hasHorizontalOverflow: codeLabel.implicitWidth > width + 1
            visible: codeBlock.code.length > 0
            Layout.fillWidth: true
            Layout.maximumHeight: (typeof root !== "undefined" ? root.uiFontPointSize : Kirigami.Theme.defaultFont.pointSize) * 1.4 * 25
            Layout.preferredHeight: Math.min(
                codeLabel.implicitHeight + Kirigami.Units.smallSpacing * 2 + (hasHorizontalOverflow ? 14 : 0),
                Layout.maximumHeight
            )
            contentWidth: codeLabel.implicitWidth
            QQC2.ScrollBar.horizontal.policy: QQC2.ScrollBar.AsNeeded

            background: Rectangle {
                color: "black"
                radius: 2
            }

            Component.onCompleted: {
                if (contentItem && contentItem.hasOwnProperty("interactive")) {
                    contentItem.interactive = Qt.binding(function() {
                        return codeScroll.contentHeight > codeScroll.height + 1
                            || codeScroll.contentWidth > codeScroll.width + 1;
                    });
                }
            }

            Kirigami.SelectableLabel {
                id: codeLabel
                width: Math.max(codeScroll.width, implicitWidth)
                padding: Kirigami.Units.smallSpacing
                text: codeBlock.code
                textFormat: Text.PlainText
                wrapMode: Text.NoWrap
                font.family: typeof root !== "undefined" ? root.codeFontFamily : "monospace"
                font.pointSize: typeof root !== "undefined" ? root.codeFontPointSize : Kirigami.Theme.defaultFont.pointSize
                color: "white"
            }
        }
    }

    // Optional native KDE syntax highlighting (fails silently if org.kde.syntaxhighlighting is not installed)
    Loader {
        id: syntaxLoader
        active: CodeBlocks.isSyntaxHighlightingAvailable() && !CodeBlocks.isPlainTextLanguage(codeBlock.language)
        source: active ? Qt.resolvedUrl("SyntaxHighlighterBridge.qml") : ""
        onStatusChanged: {
            if (status === Loader.Error) {
                CodeBlocks.markSyntaxHighlightingUnavailable();
                active = false;
            }
        }
        onLoaded: {
            item.targetTextEdit = codeLabel;
            item.language = Qt.binding(function() { return codeBlock.language; });
        }
    }

    function copyToClipboard(text) {
        if (typeof messageItem !== "undefined" && messageItem.copyToClipboard) {
            messageItem.copyToClipboard(text);
        } else {
            var temp = Qt.createQmlObject('import QtQuick 2.0; TextEdit { visible: false }', codeBlock);
            temp.text = text;
            temp.selectAll();
            temp.copy();
            temp.destroy();
        }
    }
}
