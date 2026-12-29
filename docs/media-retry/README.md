# Media batch retry copy and screenshots

OPEND-8511 · Product review pending. The feature stays off by default.

The retry panel uses the original receipt. OpenDesign users can compare time, model and cost in the original workspace’s **Usage** view. The platform ID, copy control and settings shortcut require a server-confirmed account and workspace matching the current session. The shortcut leads to the existing **Manage billing** control. The Japanese and Korean settings screens also label this control **Manage billing**. Their console usage menus are **使用量** and **사용량**. Close the plan dialog to use console navigation. Visibility depends on workspace permissions. Usage does not establish the outcome of an individual pending task. Use **Check original order** for that. A custom API key has no common billing URL.

## Copy

Counts, task IDs and estimates are dynamic. Examples use one completed item, two missing items and three total. The table includes both branches of the completion message, the red strip, notices, actions, copy feedback and related existing video confirmation text. Existing video messages that currently fall back to English are shown as rendered. Both server failure messages use the same bilingual text across locales.

| Surface | 简体中文 | English | 日本語 | 한국어 |
| --- | --- | --- | --- | --- |
| previewError | 无法确认是否已扣费。请刷新状态。 | Charge unconfirmed. Refresh the status. | 課金状況が不明です。状態を更新してください。 | 청구 여부가 불확실합니다. 상태를 새로고침하세요. |
| unknown | 若使用 OpenDesign 账号，请用原账号登录控制台，在原工作区的「用量」核对。若自带 API 密钥，请向原服务商核对。 | For OpenDesign, sign in with the original account and check Usage in the original workspace. For your own API key, check with the original provider. | OpenDesign の場合は元のアカウントでコンソールにログインし、元のワークスペースの「使用量」を確認してください。ご自身の API キーの場合は元のプロバイダーにお問い合わせください。 | OpenDesign은 기존 계정으로 콘솔에 로그인하고 기존 워크스페이스에서 사용량을 확인하세요. 개인 API 키를 사용했다면 기존 제공업체에 문의하세요. |
| console | 打开账号设置 → 管理套餐与积分 | Open account settings → Manage billing | アカウント設定を開く → Manage billing | 계정 설정 열기 → Manage billing |
| usage | 用原账号进入 OpenDesign 控制台 → 原工作区 → 用量，按生成时间和模型核对扣费。 | Sign in to the OpenDesign console with the original account. Open Usage in the original workspace and match charges by time and model. | 元のアカウントで OpenDesign コンソールを開き、元のワークスペースの「使用量」で生成日時とモデルを照合して請求額を確認してください。 | 기존 계정으로 OpenDesign 콘솔에 로그인하고 기존 워크스페이스의 사용량에서 생성 시간과 모델로 청구 내역을 확인하세요. |
| byok | 自带 API 密钥的订单请向原服务商核对。OpenTV 无法查看其账单。 | For your own API key, check with the original provider. OpenTV cannot access its bills. | ご自身の API キーを使った場合は元のプロバイダーにお問い合わせください。OpenTV では請求を確認できません。 | 개인 API 키를 사용했다면 기존 제공업체에 문의하세요. OpenTV에서는 해당 청구 내역을 볼 수 없습니다. |
| task | 任务编号 | Task ID | タスク ID | 작업 ID |
| copy | 复制编号 | Copy ID | ID をコピー | ID 복사 |
| copied | 已复制 | Copied | コピーしました | 복사됨 |
| manual | 请选中编号手动复制 | Select the ID and copy it manually | ID を選択して手動でコピーしてください | ID를 선택해 직접 복사하세요 |
| unconfirmed | 结果未确认，请先核对订单。 | Result unconfirmed. Check the order first. | 結果は未確認です。先に注文を確認してください。 | 결과가 확인되지 않았습니다. 먼저 주문을 확인하세요. |
| canCheck | 结果未确认，可查询原订单。 | Result unconfirmed. You can check the original order. | 結果は未確認です。元の注文を確認できます。 | 결과가 확인되지 않았습니다. 기존 주문을 조회할 수 있습니다. |
| charged | 已报告扣费。全部重做会重新计费。 | A charge was reported. Regenerating all items will be billed again. | 課金が報告されました。全件再生成すると再度課金されます。 | 요금이 청구된 것으로 보고되었습니다. 전체를 다시 생성하면 요금이 다시 청구됩니다. |
| partial (0) | 尚未生成成功。重新生成会计费。 | No items completed. Generating again will be billed. | 完了した項目はありません。再生成すると課金されます。 | 완료된 항목이 없습니다. 다시 생성하면 요금이 청구됩니다. |
| partial | 已完成 1 条。补齐只收剩余条目的费用，全部重做会重新计费。 | 1 complete. Pay only for missing items, or pay again for all items. | 1 件完了。残りのみ生成するとその分だけ、全件再生成すると全件分が再度課金されます。 | 1개 완료. 나머지만 생성하면 해당 수량만, 전체를 다시 생성하면 전체 수량이 다시 청구됩니다. |
| fill | 补齐剩余 2 条 | Generate 2 missing | 残り 2 件を生成 | 나머지 2개 생성 |
| all | 全部重新生成 3 条 | Regenerate all 3 | 全 3 件を再生成 | 전체 3개 다시 생성 |
| changed | 输入已改。将按新设置全部生成并计费，原结果保留在历史版本中。 | Inputs changed. All new items will be billed. Previous results stay in version history. | 入力が変更されました。新しい設定で全件生成し、全件分が課金されます。元の結果は履歴に残ります。 | 입력이 변경되었습니다. 새 설정으로 전체를 생성하고 요금을 청구합니다. 이전 결과는 버전 기록에 남습니다. |
| lookup | 结果尚未确认。查询原订单不会再次扣费。 | Result unconfirmed. Checking the original order is free. | 結果は未確認です。元の注文の確認は無料です。 | 결과가 확인되지 않았습니다. 기존 주문 조회는 무료입니다. |
| retry | 结果不明，可能已扣费。请先核对订单。重试不会重复扣费，原订单未受理时会生成并计费。 | You may have been charged. Check the order first. Retrying bills you only if the original order was never accepted. | 課金済みの可能性があります。先に注文を確認してください。再試行時は元の注文が未受理の場合のみ課金されます。 | 이미 청구되었을 수 있습니다. 먼저 주문을 확인하세요. 다시 시도하면 기존 주문이 접수되지 않은 경우에만 청구됩니다. |
| expired | 已超过 24 小时，可能已扣费。请核对原订单，不会自动重试。 | Over 24 hours have passed. You may have been charged. Check the original order. No automatic retry. | 24 時間を超えました。課金済みの可能性があります。元の注文を確認してください。自動再試行はしません。 | 24시간이 지났습니다. 이미 청구되었을 수 있으니 기존 주문을 확인하세요. 자동으로 재시도하지 않습니다. |
| check | 无法确认是否已扣费。请在原账号和工作区核对订单，暂不提交。 | Charge unconfirmed. Check orders in the original account and workspace. Nothing will be submitted. | 課金状況が不明です。元のアカウントとワークスペースで注文を確認してください。送信は保留中です。 | 청구 여부가 불확실합니다. 원래 계정과 워크스페이스에서 주문을 확인하세요. 새로 제출하지 않습니다. |
| recover | 查询原订单 | Check original order | 元の注文を確認 | 기존 주문 조회 |
| replay | 重试原订单 | Retry original order | 元の注文を再試行 | 기존 주문 재시도 |
| refresh | 刷新状态 | Refresh status | 状態を更新 | 상태 새로고침 |
| stale | 订单状态已变化，本次未提交。请查看节点上的最新状态。 | Order changed. Nothing was submitted. Check the latest status on the node. | 注文の状態が変わり、送信しませんでした。ノードで最新の状態を確認してください。 | 주문 상태가 변경되어 제출하지 않았습니다. 노드에서 최신 상태를 확인하세요. |
| hint | 请在节点上核对已完成的结果和费用后再生成。 | Check completed items and costs on the node before generating again. | 再生成する前にノードで完了済みの結果と料金を確認してください。 | 다시 생성하기 전에 노드에서 완료된 결과와 요금을 확인하세요. |
| Video without ID | 未收到任务号，请先核对原工作区的订单。重新下单可能会扣两次费用。 | No task ID was received. Check orders in the original workspace first. You may be charged twice if you place a new order. | タスク ID を受信できませんでした。元のワークスペースで注文を確認してください。再注文すると二重に課金される可能性があります。 | 작업 ID를 받지 못했습니다. 먼저 기존 워크스페이스에서 주문을 확인하세요. 다시 주문하면 요금이 두 번 청구될 수 있습니다. |
| Video · switchedPending | 原订单（custom-123）还没有结果。当前设置还没提交，重新下单可能会扣两次费用。 | The original order (custom-123) is still pending. The current settings haven’t been submitted. Placing a new order may result in two charges. | 元の注文（custom-123）はまだ結果が出ていません。現在の設定ではまだ送信していません。再注文すると二重に課金される可能性があります。 | 기존 주문(custom-123)의 결과가 아직 나오지 않았습니다. 현재 설정으로는 아직 제출하지 않았습니다. 다시 주문하면 요금이 두 번 청구될 수 있습니다. |
| Video · masked platform ID | 原订单（…）还没有结果。当前设置还没提交，重新下单可能会扣两次费用。 | The original order (…) is still pending. The current settings haven’t been submitted. Placing a new order may result in two charges. | 元の注文（…）はまだ結果が出ていません。現在の設定ではまだ送信していません。再注文すると二重に課金される可能性があります。 | 기존 주문(…)의 결과가 아직 나오지 않았습니다. 현재 설정으로는 아직 제출하지 않았습니다. 다시 주문하면 요금이 두 번 청구될 수 있습니다. |
| Video · switchedEdit | 原订单（custom-123）还没有结果。当前视频还没提交，重新下单可能会扣两次费用。 | The original order (custom-123) is still pending. The current video hasn’t been submitted. Placing a new order may result in two charges. | 元の注文（custom-123）はまだ結果が出ていません。現在の動画はまだ送信されていません。再注文すると二重に課金される可能性があります。 | 기존 주문(custom-123)의 결과가 아직 나오지 않았습니다. 현재 영상은 아직 제출되지 않았습니다. 다시 주문하면 요금이 두 번 청구될 수 있습니다. |
| Video · newEdit | 用当前视频重新下单 | Order with current video | 現在の動画で再注文 | 현재 동영상으로 다시 주문 |
| Video · orderChanged | 视频订单已变化，未提交新订单。请核对后再操作。 | The video order changed. No new order was placed. Check it and try again. | 動画の注文が変わりました。新規注文は送信していません。確認してからやり直してください。 | 영상 주문이 변경되었습니다. 새 주문은 넣지 않았습니다. 확인한 뒤 다시 시도하세요. |
| Video · checkOriginal | 查询原订单 | Check original order | 元の注文を確認 | 기존 주문 확인 |
| Video · confirmNewOnce | 重新下单 | Place a new order | 再注文する | 다시 주문 |
| Video · reorderTitle | 重新下单？ | Place a new order? | 再注文しますか？ | 다시 주문하시겠습니까? |
| Video · reorderCancel | 取消 | Cancel | キャンセル | 취소 |
| Video · confirmNewOnceWarning | 原订单（custom-123）还没有结果，之后仍可能完成并扣费。现在重新下单，可能会扣两次费用。 | The original order (custom-123) is still pending. You may be charged if it completes. If you place a new order now, you may be charged twice. | 元の注文（custom-123）はまだ結果が出ていませんが、後から完了して課金される可能性があります。今再注文すると二重に課金される可能性があります。 | 기존 주문(custom-123)의 결과가 아직 나오지 않았지만 나중에 완료되어 요금이 청구될 수 있습니다. 지금 다시 주문하면 요금이 두 번 청구될 수 있습니다. |
| Video · recoverOriginal | 原订单的结果以后仍能取回，会另存为一个版本。 |  You can retrieve the result of the original order later. It will be saved as a separate version. | 元の注文の結果は後から取得でき、別のバージョンとして保存されます。 |  기존 주문의 결과는 나중에 가져올 수 있으며 별도 버전으로 저장됩니다. |
| Video · superseded | 已按新设置下单。原订单的结果取回后另存为一个版本，不覆盖当前视频。 | New order placed. The result of the original order will be saved as a separate version when retrieved. | 新しい設定で注文しました。元の注文の結果は取得時に別のバージョンとして保存されます。 | 새 설정으로 주문했습니다. 기존 주문의 결과를 가져오면 별도 버전으로 저장됩니다. |
| Video · pending | 平台已接单，仍可能扣费 | Accepted. Charges may still apply. | Accepted. Charges may still apply. | Accepted. Charges may still apply. |
| Video · timedOut | 等待超时，云端任务可能仍在处理中，仍可能扣费。 | Local wait timed out. The cloud task may still be processing and charges may apply. | Local wait timed out. The cloud task may still be processing and charges may apply. | Local wait timed out. The cloud task may still be processing and charges may apply. |
| Video · reconciling | 提交结果待确认，请勿重复下单。可稍后继续查询并取回。 | Submission result pending confirmation. Do not place another order. Check and recover later. | Submission result pending confirmation. Do not place another order. Check and recover later. | Submission result pending confirmation. Do not place another order. Check and recover later. |
| Video · query | 继续查询并取回 | Check and recover | Check and recover | Check and recover |
| Video · ready | 生成成功，视频未保存 | Generated. Video not saved. | Generated. Video not saved. | Generated. Video not saved. |
| Video · recover | 取回原视频 | Recover original video | Recover original video | Recover original video |
| Video · masked pending order | 原订单（…）还没有结果，之后仍可能完成并扣费。现在重新下单，可能会扣两次费用。原订单的结果以后仍能取回，会另存为一个版本。 | The original order (…) is still pending. You may be charged if it completes. If you place a new order now, you may be charged twice. You can retrieve the result of the original order later. It will be saved as a separate version. | 元の注文（…）はまだ結果が出ていませんが、後から完了して課金される可能性があります。今再注文すると二重に課金される可能性があります。元の注文の結果は後から取得でき、別のバージョンとして保存されます。 | 기존 주문(…)의 결과가 아직 나오지 않았지만 나중에 완료되어 요금이 청구될 수 있습니다. 지금 다시 주문하면 요금이 두 번 청구될 수 있습니다. 기존 주문의 결과는 나중에 가져올 수 있으며 별도 버전으로 저장됩니다. |
| Video · recovered | 云端任务（…）的视频已取回。重新下单可能重复扣费。确认提交新订单吗？ | Cloud task … was recovered. A new order may incur another charge. Place a new order? | Cloud task … was recovered. A new order may incur another charge. Place a new order? | Cloud task … was recovered. A new order may incur another charge. Place a new order? |
| Video · unsuccessful | 云端任务（…）已确认未成功。重新下单可能重复扣费。确认提交新订单吗？ | Cloud task … did not succeed. A new order may incur another charge. Place a new order? | Cloud task … did not succeed. A new order may incur another charge. Place a new order? | Cloud task … did not succeed. A new order may incur another charge. Place a new order? |
| Video · timeout notification | 等待超时，云端任务可能仍在处理中，仍可能扣费。 … | Local wait timed out. The cloud task may still be processing and charges may apply. … | Local wait timed out. The cloud task may still be processing and charges may apply. … | Local wait timed out. The cloud task may still be processing and charges may apply. … |
| Video · unconfirmed notification | 提交结果待确认，请勿重复下单。可稍后继续查询并取回。 … | Submission result pending confirmation. Do not place another order. Check and recover later. … | Submission result pending confirmation. Do not place another order. Check and recover later. … | Submission result pending confirmation. Do not place another order. Check and recover later. … |
| Video · pending notification | 平台已接单，仍可能扣费 … | Accepted. Charges may still apply. … | Accepted. Charges may still apply. … | Accepted. Charges may still apply. … |
| Video · failed receipt | Cloud video task … failed. / 云端视频任务（…）未成功。 | Cloud video task … failed. / 云端视频任务（…）未成功。 | Cloud video task … failed. / 云端视频任务（…）未成功。 | Cloud video task … failed. / 云端视频任务（…）未成功。 |
| Video · failed recheck | Cloud task … failed. No new order placed. / 云端任务（…）未成功，未重复下单。 | Cloud task … failed. No new order placed. / 云端任务（…）未成功，未重复下单。 | Cloud task … failed. No new order placed. / 云端任务（…）未成功，未重复下单。 | Cloud task … failed. No new order placed. / 云端任务（…）未成功，未重复下单。 |

## Browser captures

Cropped from the canvas using the mock platform. The solid red image is a test asset. The custom provider example shows the manual copy fallback. The baseline is main at 31cafb1e.

| State | 简体中文 | English |
| --- | --- | --- |
| Before · lookup | ![zh-CN before](zh-CN-before.png) | ![en-US before](en-US-before.png) |
| lookup | ![zh-CN lookup](zh-CN-lookup.png) | ![en-US lookup](en-US-lookup.png) |
| charged | ![zh-CN charged](zh-CN-charged.png) | ![en-US charged](en-US-charged.png) |
| retry | ![zh-CN retry](zh-CN-retry.png) | ![en-US retry](en-US-retry.png) |
| expired | ![zh-CN expired](zh-CN-expired.png) | ![en-US expired](en-US-expired.png) |
| check | ![zh-CN check](zh-CN-check.png) | ![en-US check](en-US-check.png) |
| byok | ![zh-CN byok](zh-CN-byok.png) | ![en-US byok](en-US-byok.png) |
| partial | ![zh-CN partial](zh-CN-partial.png) | ![en-US partial](en-US-partial.png) |
| changed | ![zh-CN changed](zh-CN-changed.png) | ![en-US changed](en-US-changed.png) |
| off | ![zh-CN off](zh-CN-off.png) | ![en-US off](en-US-off.png) |

## Receipt ownership

The examples below use a simulated 401 while polling a submitted video. Switching accounts, switching workspaces or losing the preview hides the platform task ID and account shortcut. Refresh remains available where the existing panel supports it. The custom provider example above still uses its own receipt.

| Scenario | 简体中文 | English |
| --- | --- | --- |
| Saved failure · other account | ![Chinese failure notice](zh-CN-failed.png) | ![English failure notice](en-US-failed.png) |
| Task queue · other workspace | ![Chinese task queue](zh-CN-queue.png) | ![English task queue](en-US-queue.png) |
| Other workspace · single video | ![zh-CN workspace-1](zh-CN-workspace-1.png) | ![en-US workspace-1](en-US-workspace-1.png) |
| Other workspace · batch | ![zh-CN workspace-2](zh-CN-workspace-2.png) | ![en-US workspace-2](en-US-workspace-2.png) |
| Preview unavailable · single video | ![zh-CN offline-1](zh-CN-offline-1.png) | ![en-US offline-1](en-US-offline-1.png) |
| Preview unavailable · batch | ![zh-CN offline-2](zh-CN-offline-2.png) | ![en-US offline-2](en-US-offline-2.png) |
| Preview unavailable · unknown provider | ![zh-CN unknown](zh-CN-unknown.png) | ![en-US unknown](en-US-unknown.png) |

The original account and workspace show the following menu labels.

| 日本語 | 한국어 |
| --- | --- |
| ![ja-JP owner-1](ja-JP-owner-1.png) | ![ko-KR owner-1](ko-KR-owner-1.png) |

## Queue identification

Pending platform orders show the node title in the queue. The example uses Sunrise and Sunset in the same workspace. Selecting Sunset retrieved that video and left Sunrise pending. Failed platform polls omit the task ID suffix in error details and tooltips.

![Two pending videos with their node titles](zh-CN-two-videos.png)

## Narrow windows

With the feature enabled, a platform task ID is shown in the verified dock. The timeout notice omits the raw ID. The task queue, notifications, changed-settings notices, remake and reorder confirmations use an ellipsis for platform IDs. Confirmed custom provider receipts retain their task IDs. A host without a comparable account scope keeps the original recovery controls but cannot display the platform ID or billing shortcut.

The highlighted custom task ID below contains consecutive spaces. The selection preserves the full ID. The receipt scrolls independently so the warning and footer remain visible at 1024 × 720.

![Long custom task ID at 1024 × 720](zh-CN-long.png)
