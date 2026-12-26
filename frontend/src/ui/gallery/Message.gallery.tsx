import { Message, MessageNotice } from '../Message';
import { MessageList } from '../MessageList';
import { Collapsible } from '../Collapsible';
import { Text } from '../Text';

export default function Messages() {
  return (
    <MessageList aria-label="Conversation">
      <MessageNotice divider>Context cleared</MessageNotice>
      <Message kind="user" metadata="Sent during a turn · 1 image">
        Which test failed?
      </Message>
      <Message kind="thinking">
        <Collapsible label="Thought">
          <Text variant="supporting">Checking the logs.</Text>
        </Collapsible>
      </Message>
      <Message kind="assistant">The build stopped before the tests started. The lock file needs an update.</Message>
      <Message kind="user">Update the lock file.</Message>
      <MessageNotice>Interrupted</MessageNotice>
      <MessageNotice shape="info">Stopped at a usage limit</MessageNotice>
      <MessageNotice shape="error">The turn failed</MessageNotice>
    </MessageList>
  );
}
