import { createApp, ref } from 'vue'
import { describe, it } from 'vitest'

describe('Custom App Debugging', () => {
  it('should update message on button click', () => {
    const App = {
      setup() {
        const title = ref('你好 Vue3源码!')
        const message = ref('从今天开始我们要阅读Vue3源码了.')

        const updateMessage = () => {
          message.value = 'Message has been updated!'
        }

        return {
          title,
          message,
          updateMessage,
        }
      },
      template: `
        <div>
          <h1>{{ title }}</h1>
          <p>{{ message }}</p>
          <button @click="updateMessage">Update Message</button>
        </div>
      `,
    }

    const app = createApp(App)
    app.mount(document.createElement('div'))
  })
})
